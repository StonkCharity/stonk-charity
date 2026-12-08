/**
 * REGRESSION for review v2 finding 1 (8 Dec 2026): a keeper pre-created StonkFun's canonical CPMM
 * pool (config CRRS5) for a launch that had not graduated and burned into it (PoC passed). The
 * program now also requires the pool's creator to be StonkFun's forwarder: this must be REFUSED.
 */
/**
 * PoC: CRRS5 (StonkFun's CPMM config) has disable_create_pool = false, so ANYONE can create the
 * CANONICAL PDA pool (CRRS5, mint, quote) before a launch graduates. The keeper does so with its own
 * ratio + liquidity, burns the vault's burn leg into it, withdraws the LP: steals the burn leg.
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { Keypair, PublicKey, SystemProgram, ComputeBudgetProgram } from '@solana/web3.js'
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, NATIVE_MINT, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, createInitializeMint2Instruction, createMintToInstruction, getMintLen } from '@solana/spl-token'
import BN from 'bn.js'
import { CREATE_CPMM_POOL_FEE_ACC, getCreatePoolKeys, getPdaPoolAuthority, makeCreateCpmmPoolInInstruction, makeWithdrawCpmmInInstruction } from '@raydium-io/raydium-sdk-v2'
import { conn, assertFork, fund, installProgram, send, balance, errorName, writeBurnTerms, setConfig } from './harness.mjs'
import * as C from '../lib/charity.ts'
import { readCpmm, swapSolIn, CPMM } from '../lib/cpmm.ts'
import { ataOf } from '../lib/launchlab.ts'

const admin = Keypair.generate(), keeper = Keypair.generate(), mintKp = Keypair.generate()
const MINT = mintKp.publicKey
const OWED = 300_000_000n
const tsend = (ixs, sg) => send(ixs, sg).then((r) => r, (e) => ({ err: e.message.slice(0, 300), logs: e.logs ?? String(e.message).split('\n') }))
const CFG = new PublicKey('CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ')

before(async () => {
  await assertFork()
  for (const k of [admin, keeper]) await fund(k.publicKey, 60)
  await installProgram(admin.publicKey)
  await setConfig({ admin: admin.publicKey, keeper: keeper.publicKey, claimsSigner: admin.publicKey })
})

test('a keeper-made canonical CRRS5 pool is refused for burns (pool creator must be StonkFun)', async () => {
  const space = getMintLen([])
  const kW = ataOf(keeper.publicKey, NATIVE_MINT, TOKEN_PROGRAM_ID), kT = ataOf(keeper.publicKey, MINT, TOKEN_2022_PROGRAM_ID)
  await tsend([
    SystemProgram.createAccount({ fromPubkey: keeper.publicKey, newAccountPubkey: MINT, lamports: await conn.getMinimumBalanceForRentExemption(space), space, programId: TOKEN_2022_PROGRAM_ID }),
    createInitializeMint2Instruction(MINT, 6, keeper.publicKey, null, TOKEN_2022_PROGRAM_ID),
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, kW, keeper.publicKey, NATIVE_MINT, TOKEN_PROGRAM_ID),
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, kT, keeper.publicKey, MINT, TOKEN_2022_PROGRAM_ID),
    createMintToInstruction(MINT, kT, keeper.publicKey, 1_000_000n, [], TOKEN_2022_PROGRAM_ID),
    SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: kW, lamports: 40_000_000_000 }),
    createSyncNativeInstruction(kW),
  ], [keeper, mintKp]).then((x) => { if (x.err) throw new Error(x.err) })

  const [mA, mB] = Buffer.compare(MINT.toBuffer(), NATIVE_MINT.toBuffer()) < 0 ? [MINT, NATIVE_MINT] : [NATIVE_MINT, MINT]
  const pA = mA.equals(MINT) ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID, pB = mB.equals(MINT) ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID
  const k = getCreatePoolKeys({ programId: CPMM, configId: CFG, mintA: mA, mintB: mB })
  const amt = (m) => (m.equals(MINT) ? new BN(1000) : new BN(35_000_000_000))
  const kLp = ataOf(keeper.publicKey, k.lpMint, TOKEN_PROGRAM_ID)
  const create = makeCreateCpmmPoolInInstruction(CPMM, keeper.publicKey, CFG, getPdaPoolAuthority(CPMM).publicKey, k.poolId, mA, mB, k.lpMint,
    ataOf(keeper.publicKey, mA, pA), ataOf(keeper.publicKey, mB, pB), kLp, k.vaultA, k.vaultB, CREATE_CPMM_POOL_FEE_ACC, pA, pB, k.observationId, amt(mA), amt(mB), new BN(0))
  const rc = await tsend([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), create], [keeper])
  console.log('create on CRRS5:', rc.err ? 'REFUSED ' + JSON.stringify(rc.err) + '\n' + (rc.logs ?? []).slice(-6).join('\n') : 'OK pool ' + k.poolId.toBase58())
  if (rc.err) return

  const { vault, floor } = await writeBurnTerms(C, MINT, { owedBurn: OWED })
  await new Promise((r) => setTimeout(r, 3000))
  const view = await readCpmm(conn, k.poolId)
  const keeperSol0 = await balance(keeper.publicKey)
  const prep = [
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ataOf(vault, MINT, TOKEN_2022_PROGRAM_ID), vault, MINT, TOKEN_2022_PROGRAM_ID),
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, C.vaultWsol(vault), vault, NATIVE_MINT, TOKEN_PROGRAM_ID),
  ]
  const r = await tsend([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...prep, C.burnIx({ keeper: keeper.publicKey, mint: MINT, leg: 0, amountIn: OWED, swap: swapSolIn(vault, view, OWED, 1n) })], [keeper])
  assert.equal(errorName(r), 'WrongPool', 'refused: not a StonkFun-created pool')
  assert.ok(await balance(vault) >= floor + OWED, 'the vault kept the burn leg')
})
