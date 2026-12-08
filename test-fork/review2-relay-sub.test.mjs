/**
 * Review v2: relay account substitution is refused (safe), and REGRESSION for finding 2: under a
 * shortfall (an issuer clawback) donate must no longer spend the legs' share.
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { Keypair, PublicKey } from '@solana/web3.js'
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { conn, assertFork, fund, installProgram, send, errorName, rpc, setConfig } from './harness.mjs'
import * as C from '../lib/charity.ts'

const tsend = (ixs, sg) => send(ixs, sg).then((r) => r, (e) => ({ err: e.message.slice(0, 200), logs: e.logs ?? String(e.message).split('\n') }))
const ST_JUDE = C.configIdKey('0xdc5048cf6f801b9b9a3d2d671f1869386bd455ec1fd4f2fb181c26985ec4ad46')
const STONK = new PublicKey('6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx')
const Q = { mint: STONK, program: TOKEN_PROGRAM_ID }
const admin = Keypair.generate(), keeper = Keypair.generate(), attacker = Keypair.generate(), legWallet = Keypair.generate().publicKey
const tokenBal = async (k) => BigInt((await conn.getTokenAccountBalance(k).catch(() => ({ value: { amount: '0' } }))).value.amount)

async function writeTerms(mint, { charityOwed, legOwed, vaultAmount }) {
  const termsBump = PublicKey.findProgramAddressSync([Buffer.from('terms'), mint.toBuffer()], C.PROGRAM_ID)[1]
  const vaultBump = PublicKey.findProgramAddressSync([Buffer.from('vault'), mint.toBuffer()], C.PROGRAM_ID)[1]
  const floor = BigInt(await conn.getMinimumBalanceForRentExemption(0))
  const b = Buffer.alloc(C.TERMS_SIZE)
  Buffer.from(C.ACCOUNT_DISC.Terms).copy(b, 0)
  mint.toBuffer().copy(b, 8); Keypair.generate().publicKey.toBuffer().copy(b, 40); ST_JUDE.toBuffer().copy(b, 72)
  STONK.toBuffer().copy(b, 104); TOKEN_PROGRAM_ID.toBuffer().copy(b, 136)
  b.writeUInt16LE(6000, 168); b[170] = 1
  b[171] = 1; b.writeUInt16LE(4000, 172); legWallet.toBuffer().copy(b, 174)
  b.writeBigUInt64LE(legOwed, 386)
  b.writeBigUInt64LE(charityOwed, 474)
  b.writeBigUInt64LE(floor, 498)
  b[514] = vaultBump; b[515] = termsBump
  const terms = C.termsPda(mint), vault = C.vaultPda(mint)
  await rpc('surfnet_setAccount', [terms.toBase58(), { lamports: await conn.getMinimumBalanceForRentExemption(b.length), data: b.toString('hex'), owner: C.PROGRAM_ID.toBase58(), executable: false }])
  await rpc('surfnet_setAccount', [vault.toBase58(), { lamports: Number(floor) }])
  await rpc('surfnet_setTokenAccount', [vault.toBase58(), STONK.toBase58(), { amount: Number(vaultAmount) }, TOKEN_PROGRAM_ID.toBase58()])
  return { vault, vq: getAssociatedTokenAddressSync(STONK, vault, true) }
}

before(async () => {
  await assertFork()
  for (const k of [admin, keeper, attacker]) await fund(k.publicKey, 5)
  await installProgram(admin.publicKey)
  await setConfig({ admin: admin.publicKey, keeper: keeper.publicKey, claimsSigner: admin.publicKey })
})

test('stranger swaps the relay debouncer token account for its own', async () => {
  const mint = Keypair.generate().publicKey
  const { vq } = await writeTerms(mint, { charityOwed: 6n * 10n ** 12n, legOwed: 4n * 10n ** 12n, vaultAmount: 10n ** 13n })
  const mine = getAssociatedTokenAddressSync(STONK, attacker.publicKey)
  const ix = C.donateIx({ payer: attacker.publicKey, mint, configId: ST_JUDE, source: 'quote', quote: Q })
  ix.keys[7] = { pubkey: mine, isSigner: false, isWritable: true }
  const r = await tsend([createAssociatedTokenAccountIdempotentInstruction(attacker.publicKey, mine, attacker.publicKey, STONK), ix], [attacker])
  console.log('substituted debouncer ATA:', r.err ? 'REFUSED ' + (r.logs ?? []).filter((l) => /rror|failed/.test(l)).slice(-2).join(' | ') : 'LANDED', 'attacker got', await tokenBal(mine))
  assert.ok(r.err)
  // also another config's debouncer accounts (different charity) with our config id
  const other = C.relayAccounts(new PublicKey(Buffer.alloc(32, 7)), STONK, TOKEN_PROGRAM_ID)
  const ix2 = C.donateIx({ payer: attacker.publicKey, mint, configId: ST_JUDE, source: 'quote', quote: Q })
  ix2.keys[5] = { ...ix2.keys[5], pubkey: other.epochTracker }; ix2.keys[6] = { ...ix2.keys[6], pubkey: other.debouncer }; ix2.keys[7] = { ...ix2.keys[7], pubkey: other.debouncerTokenAccount }
  const r2 = await tsend([ix2], [attacker])
  console.log('other config relay accounts:', r2.err ? 'REFUSED' : 'LANDED')
  assert.ok(r2.err)
  assert.equal(await tokenBal(vq), 10n ** 13n)
})

test('shortfall (issuer clawback): donate is REFUSED instead of spending the legs share', async () => {
  const mint = Keypair.generate().publicKey
  // held = 6e12 + 4e12 = 1e13, but only 7e12 left (3e12 clawed back by a permanent delegate)
  const { vq } = await writeTerms(mint, { charityOwed: 6n * 10n ** 12n, legOwed: 4n * 10n ** 12n, vaultAmount: 7n * 10n ** 12n })
  const r = await tsend([C.donateIx({ payer: attacker.publicKey, mint, configId: ST_JUDE, source: 'quote', quote: Q })], [attacker])
  assert.equal(errorName(r), 'VaultShort')
  assert.equal(await tokenBal(vq), 7n * 10n ** 12n, 'nothing left the vault')
  const lw = getAssociatedTokenAddressSync(STONK, legWallet)
  const p = await tsend([createAssociatedTokenAccountIdempotentInstruction(attacker.publicKey, lw, legWallet, STONK), C.payWalletTokenIx({ mint, leg: 0, recipient: legWallet, quote: Q })], [attacker])
  assert.equal(errorName(p), 'VaultShort', 'payouts wait for the hole to be refilled, nobody is paid from others')
})
