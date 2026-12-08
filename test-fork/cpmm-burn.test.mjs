/**
 * The burn leg AFTER graduation: on a real graduated StonkFun SOL pool (STONK10, CPMM), with a
 * Terms account written into the fork for that mint (terms can only be registered before a mint
 * exists, so a live graduated launch of ours cannot be made on a fork in reasonable time).
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { Keypair, PublicKey } from '@solana/web3.js'
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, NATIVE_MINT, createAssociatedTokenAccountIdempotentInstruction, getMint } from '@solana/spl-token'
import { conn, assertFork, fund, installProgram, programDataAddress, send, errorName, balance, rpc, writeBurnTerms, setConfig } from './harness.mjs'
import * as C from '../lib/charity.ts'
import { readCpmmFor, quoteSolIn, swapSolIn } from '../lib/cpmm.ts'
import { ataOf } from '../lib/launchlab.ts'

const MINT = new PublicKey('AqoPZcUumKUBHrnfBsNtoNuneYEjoimaiWYq8GH8gpX9') // STONK10, graduated, SOL pair
const admin = Keypair.generate()
const keeper = Keypair.generate()
const OWED = 300_000_000n // under 1% of the pool's SOL side

before(async () => {
  await assertFork()
  for (const k of [admin, keeper]) await fund(k.publicKey, 20)
  await installProgram(admin.publicKey)
  await setConfig({ admin: admin.publicKey, keeper: keeper.publicKey, claimsSigner: admin.publicKey })
})

test('burn after graduation buys on CPMM and burns', async () => {
  const v = await readCpmmFor(conn, MINT)
  assert.ok(v, 'graduated pool found by PDA')
  const { terms, vault, floor } = await writeBurnTerms(C, MINT, { owedBurn: OWED })
  const t = C.decodeTerms(terms, (await conn.getAccountInfo(terms)).data)
  assert.equal(t.legs[0].kind, 'burn')
  assert.equal(t.legs[0].owed, OWED)

  const out = quoteSolIn(v, OWED)
  const swap = swapSolIn(vault, v, OWED, (out * 98n) / 100n)
  const prep = [
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ataOf(vault, MINT, TOKEN_2022_PROGRAM_ID), vault, MINT, TOKEN_2022_PROGRAM_ID),
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, C.vaultWsol(vault), vault, NATIVE_MINT, TOKEN_PROGRAM_ID),
  ]
  const supply0 = (await getMint(conn, MINT, 'confirmed', TOKEN_2022_PROGRAM_ID)).supply
  const r = await send([...prep, C.burnIx({ keeper: keeper.publicKey, mint: MINT, leg: 0, amountIn: OWED, swap })], [keeper])
  const ev = C.parseEvents(r.logs).find((e) => e.name === 'Burned')
  assert.equal(ev.spent, OWED)
  const supply1 = (await getMint(conn, MINT, 'confirmed', TOKEN_2022_PROGRAM_ID)).supply
  assert.equal(supply0 - supply1, ev.burned)
  assert.ok(ev.burned >= (out * 98n) / 100n && ev.burned <= out, `quote ${out}, got ${ev.burned}`)
  assert.equal(await balance(vault), floor)
  console.log(`  CPMM burn: ${Number(OWED) / 1e9} SOL → ${Number(ev.burned) / 1e6} STONK10 burned (quote ${Number(out) / 1e6}), tx ${r.bytes} B`)
})

test('a burn over 1% of the pool SOL side is refused (bounds any sandwich)', async () => {
  const v = await readCpmmFor(conn, MINT)
  const sol = v.mintA.equals(NATIVE_MINT) ? v.reserveA : v.reserveB
  const big = sol / 50n
  const { vault } = await writeBurnTerms(C, MINT, { owedBurn: big })
  const prep = [
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ataOf(vault, MINT, TOKEN_2022_PROGRAM_ID), vault, MINT, TOKEN_2022_PROGRAM_ID),
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, C.vaultWsol(vault), vault, NATIVE_MINT, TOKEN_PROGRAM_ID),
  ]
  const r = await send([...prep, C.burnIx({ keeper: keeper.publicKey, mint: MINT, leg: 0, amountIn: big, swap: swapSolIn(vault, v, big, 0n) })], [keeper], { expectError: true })
  assert.equal(errorName(r), 'BurnTooLarge')
})
