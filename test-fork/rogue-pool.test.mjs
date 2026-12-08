/**
 * REGRESSION for review finding 1 (8 Dec 2026). Originally a PoC that PASSED (the keeper took the
 * whole burn leg). Now the program must REFUSE the rogue pool.
 *
 * PoC: the keeper steals a burn leg's owed SOL by routing the vault's buy through a CPMM pool it
 * created itself (any amm_config, any ratio), then withdrawing that pool's liquidity.
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { Keypair, PublicKey, SystemProgram, ComputeBudgetProgram } from '@solana/web3.js'
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, NATIVE_MINT, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, getMint } from '@solana/spl-token'
import BN from 'bn.js'
import { CREATE_CPMM_POOL_FEE_ACC, getCreatePoolKeys, getPdaPoolAuthority, makeCreateCpmmPoolInInstruction, makeWithdrawCpmmInInstruction, makeSwapCpmmBaseInInstruction } from '@raydium-io/raydium-sdk-v2'
import { conn, assertFork, fund, installProgram, programDataAddress, send, balance, rpc, errorName, writeBurnTerms, setConfig } from './harness.mjs'
import * as C from '../lib/charity.ts'
import { readCpmmFor, swapSolIn, quoteSolIn, CPMM } from '../lib/cpmm.ts'
import { ataOf } from '../lib/launchlab.ts'

const MINT = new PublicKey('AqoPZcUumKUBHrnfBsNtoNuneYEjoimaiWYq8GH8gpX9') // STONK10 (graduated, token-2022)
const admin = Keypair.generate(), keeper = Keypair.generate()
const OWED = 300_000_000n
const ammCfg = (i) => PublicKey.findProgramAddressSync([Buffer.from('amm_config'), Buffer.from([i >> 8, i & 255])], CPMM)[0]

before(async () => {
  await assertFork()
  for (const k of [admin, keeper]) await fund(k.publicKey, 20)
  await installProgram(admin.publicKey)
  await setConfig({ admin: admin.publicKey, keeper: keeper.publicKey, claimsSigner: admin.publicKey })
})

test('a keeper routing the burn through its OWN CPMM pool is refused', async () => {
  const { vault, floor } = await writeBurnTerms(C, MINT, { owedBurn: OWED })
  const real = await readCpmmFor(conn, MINT)
  const kW = ataOf(keeper.publicKey, NATIVE_MINT, TOKEN_PROGRAM_ID), kT = ataOf(keeper.publicKey, MINT, TOKEN_2022_PROGRAM_ID)
  await send([
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, kW, keeper.publicKey, NATIVE_MINT, TOKEN_PROGRAM_ID),
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, kT, keeper.publicKey, MINT, TOKEN_2022_PROGRAM_ID),
    SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: kW, lamports: 1_000_000_000 }),
    createSyncNativeInstruction(kW),
    swapSolIn(keeper.publicKey, real, 1_000_000n, 1n),
  ], [keeper])

  // 2. keeper creates a rogue STONK10/WSOL pool under a different amm_config: 1000 raw tokens vs 0.01 SOL
  const [mA, mB] = Buffer.compare(MINT.toBuffer(), NATIVE_MINT.toBuffer()) < 0 ? [MINT, NATIVE_MINT] : [NATIVE_MINT, MINT]
  const pA = mA.equals(MINT) ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID, pB = mB.equals(MINT) ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID
  const cfg = ammCfg(0)
  const k = getCreatePoolKeys({ programId: CPMM, configId: cfg, mintA: mA, mintB: mB })
  const amt = (m) => (m.equals(MINT) ? new BN(1000) : new BN(10_000_000))
  const kLp = ataOf(keeper.publicKey, k.lpMint, TOKEN_PROGRAM_ID)
  const create = makeCreateCpmmPoolInInstruction(CPMM, keeper.publicKey, cfg, getPdaPoolAuthority(CPMM).publicKey, k.poolId, mA, mB, k.lpMint,
    ataOf(keeper.publicKey, mA, pA), ataOf(keeper.publicKey, mB, pB), kLp, k.vaultA, k.vaultB, CREATE_CPMM_POOL_FEE_ACC, pA, pB, k.observationId, amt(mA), amt(mB), new BN(0))
  await send([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), create], [keeper])
  const rogue = { ...real, poolId: k.poolId, configId: cfg, vaultA: k.vaultA, vaultB: k.vaultB, observationId: k.observationId }

  await new Promise((r) => setTimeout(r, 5000))
  // 3. burn: the vault's whole owed 0.3 SOL goes into the rogue pool for ~1000 raw tokens; min_out = 1
  const keeperSol0 = await balance(keeper.publicKey)
  const prep = [
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ataOf(vault, MINT, TOKEN_2022_PROGRAM_ID), vault, MINT, TOKEN_2022_PROGRAM_ID),
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, C.vaultWsol(vault), vault, NATIVE_MINT, TOKEN_PROGRAM_ID),
  ]
  const r = await send([...prep, C.burnIx({ keeper: keeper.publicKey, mint: MINT, leg: 0, amountIn: OWED, swap: swapSolIn(vault, rogue, OWED, 1n) })], [keeper], { expectError: true })
  assert.equal(errorName(r), 'WrongPool')
  assert.equal(await balance(vault), floor + OWED, 'the vault kept every lamport')
  // and the same rogue pool smuggled in through the LaunchLab door is refused too
  const ll = { ...swapSolIn(vault, rogue, OWED, 1n), programId: new PublicKey('LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj') }
  const r2 = await send([...prep, C.burnIx({ keeper: keeper.publicKey, mint: MINT, leg: 0, amountIn: OWED, swap: ll })], [keeper], { expectError: true })
  assert.equal(errorName(r2), 'WrongSwap')
})
