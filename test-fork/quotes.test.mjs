/**
 * v2: launches paired with other quote tokens, on a mainnet fork with the real LaunchLab, the real
 * donate.gg relay and Jupiter's real routes.
 *   STONK (donate.gg takes it as is): launch + dev buy in STONK → forward → keeper splits and donates
 *     STONK, pays the wallet leg in STONK, burns on the STONK pool.
 *   SPYX (an xStock donate.gg refuses): launch → forward → keeper splits, converts the charity's share
 *     to SOL via Jupiter into the vault's WSOL, donates that SOL.
 * StonkFun's forwarder is off chain: a forward is modelled as the token transfer it is on mainnet.
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { Keypair, PublicKey, SystemProgram } from '@solana/web3.js'
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync, getMint, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token'
import { conn, assertFork, fund, installProgram, send, makeLut, errorName, rpc, setConfig } from './harness.mjs'
import * as C from '../lib/charity.ts'
import { planCharityLaunch, freshView, compileLaunch } from '../lib/launch.ts'
import { readFeeConfig, readPool, buyInstructions } from '../lib/launchlab.ts'
import { fetchPricing } from '../lib/stonkfun.ts'
import { lutAddresses } from '../lib/lut.ts'
import { quoteRoute } from '../lib/quotes.ts'
import { runPass } from '../keeper/src/pass.ts'

const ST_JUDE = C.configIdKey('0xdc5048cf6f801b9b9a3d2d671f1869386bd455ec1fd4f2fb181c26985ec4ad46')
const STONK = new PublicKey('6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx')
const SPYX = new PublicKey('XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W')
const admin = Keypair.generate(), keeper = Keypair.generate(), launcher = Keypair.generate(), trader = Keypair.generate(), funder = Keypair.generate()
let lut

async function quoteOf(mint) {
  const info = await conn.getAccountInfo(mint)
  return { mint, program: info.owner, decimals: info.data.readUInt8(44), info }
}
/** Give `owner` `amount` of a token (fork cheatcode, works for Token-2022 too). */
const giveTokens = (owner, q, amount) => rpc('surfnet_setTokenAccount', [owner.toBase58(), q.mint.toBase58(), { amount: Number(amount) }, q.program.toBase58()])

async function launchOn(q, { legs, charityBps, devBuy }) {
  const pricing = await fetchPricing(q.mint.toBase58())
  const mint = Keypair.generate()
  const fees = await readFeeConfig(conn, freshView(pricing, mint.publicKey, C.vaultPda(mint.publicKey)))
  const plan = planCharityLaunch({ payer: launcher.publicKey, pricing, name: `Pair ${pricing.quote.symbol}`, symbol: 'PAIR', uri: 'https://stonkcharity.xyz/logos/' + 'c'.repeat(32) + '.json', devBuy, configId: ST_JUDE, charityBps, legs }, mint, fees)
  const { blockhash } = await conn.getLatestBlockhash()
  const c = compileLaunch(plan, launcher.publicKey, mint, blockhash, [lut])
  if (c.mode === 'atomic') await send(plan.atomicIxs, [launcher, mint], { luts: [lut] })
  else {
    await send(plan.registerIxs, [launcher, mint])
    await send(plan.launchIxs, [launcher, mint], { luts: [lut] })
  }
  return { mint: mint.publicKey, plan, pricing, mode: c.mode, sizes: c.sizes }
}
/** A StonkFun forward: the quote token into the vault's ATA. */
async function forward(q, vault, amount) {
  const ata = getAssociatedTokenAddressSync(q.mint, vault, true, q.program)
  const src = getAssociatedTokenAddressSync(q.mint, funder.publicKey, true, q.program)
  await send([createAssociatedTokenAccountIdempotentInstruction(funder.publicKey, ata, vault, q.mint, q.program), createTransferCheckedInstruction(src, q.mint, ata, funder.publicKey, amount, q.decimals, [], q.program)], [funder])
}
const terms = async (mint) => C.decodeTerms(C.termsPda(mint), (await conn.getAccountInfo(C.termsPda(mint))).data)
const tokenBal = async (k) => BigInt((await conn.getTokenAccountBalance(k).catch(() => ({ value: { amount: '0' } }))).value.amount)

before(async () => {
  await assertFork()
  process.env.JUPITER_EXCLUDE_DEXES = 'Scorch' // cannot run on a fork (UnsupportedProgramId); mainnet routes stay unrestricted
  for (const k of [admin, keeper, launcher, trader, funder]) await fund(k.publicKey, 50)
  await installProgram(admin.publicKey)
  await setConfig({ admin: admin.publicKey, keeper: keeper.publicKey, claimsSigner: admin.publicKey })
  lut = await makeLut(admin, lutAddresses(await fetchPricing()))
})

test('quote routes: STONK direct, SPYX convert, SOL native', async () => {
  assert.equal(quoteRoute(STONK, (await quoteOf(STONK)).info), 'direct')
  assert.equal(quoteRoute(SPYX, (await quoteOf(SPYX)).info), 'convert')
  assert.equal(quoteRoute(C.WSOL, (await quoteOf(C.WSOL)).info), 'native')
})

test('STONK pair: launch + dev buy in STONK; keeper donates STONK, pays the wallet in STONK, burns on the STONK pool', async () => {
  const q = await quoteOf(STONK)
  await giveTokens(launcher.publicKey, q, 10n ** 15n)
  await giveTokens(trader.publicKey, q, 10n ** 16n)
  await giveTokens(funder.publicKey, q, 10n ** 16n)
  const wallet = Keypair.generate().publicKey
  const L = await launchOn(q, { charityBps: 6000, legs: [{ kind: 'wallet', bps: 2000, wallet }, { kind: 'burn', bps: 2000 }], devBuy: 10n ** 13n })
  console.log(`  STONK launch: ${L.mode}, ${L.sizes.join(' + ')} B`)
  const view = await readPool(conn, L.mint, STONK)
  assert.ok(view.creator.equals(L.plan.vault) && view.mintB.equals(STONK))
  const t0 = await terms(L.mint)
  assert.ok(t0.quote.mint.equals(STONK) && t0.quote.program.equals(q.program))
  for (let i = 0; i < 3; i++) await send(buyInstructions(trader.publicKey, await readPool(conn, L.mint, STONK), 5n * 10n ** 12n, 0n), [trader]) // 5,000 STONK each (~$270), well inside the 93.6k STONK raise
  const FWD = 3n * 10n ** 13n // 30,000 STONK (9 dp) ≈ $1.6k at ~$0.053
  await forward(q, L.plan.vault, FWD)
  // wrong source is refused
  const bad = await send([C.donateIx({ payer: keeper.publicKey, mint: L.mint, configId: ST_JUDE, source: 'native' })], [keeper], { expectError: true })
  assert.ok(bad.err)
  const ra = C.relayAccounts(ST_JUDE, STONK, q.program)
  const relay0 = await tokenBal(ra.debouncerTokenAccount)
  const acts = await runPass(conn, keeper, { send: true, solUsd: 60, quoteUsd: async () => 0.053, waiting: {}, log: (a) => console.log(`  ${a.what}: ${a.status}${a.detail ? ' (' + a.detail.slice(0, 90) + ')' : ''}`) })
  const by = (w) => acts.find((a) => a.what.startsWith(w))
  assert.equal(by('split + donate').status, 'landed')
  assert.equal(by('pay wallet').status, 'landed')
  assert.equal(by('burn').status, 'landed')
  const t1 = await terms(L.mint)
  assert.equal(t1.donated, (FWD * 6000n) / 10000n, 'donated 60% in STONK')
  assert.equal(await tokenBal(ra.debouncerTokenAccount) - relay0, t1.donated, "the relay's STONK vault for St. Jude received exactly that")
  assert.equal(await tokenBal(getAssociatedTokenAddressSync(STONK, wallet, true, q.program)), (FWD * 2000n) / 10000n, 'wallet leg paid in STONK')
  assert.ok(t1.legs[1].paid > 0n, 'burn spent STONK')
  // token payout only to the leg wallet's own token account
  await forward(q, L.plan.vault, FWD)
  await send([C.splitIx({ mint: L.mint, quote: { mint: STONK, program: q.program } })], [keeper])
  const stranger = Keypair.generate()
  await fund(stranger.publicKey, 1)
  const strangerAta = getAssociatedTokenAddressSync(STONK, stranger.publicKey, true, q.program)
  const ix = C.payWalletTokenIx({ mint: L.mint, leg: 0, recipient: stranger.publicKey, quote: { mint: STONK, program: q.program } })
  const wrong = await send([createAssociatedTokenAccountIdempotentInstruction(stranger.publicKey, strangerAta, stranger.publicKey, STONK, q.program), ix], [stranger], { expectError: true })
  assert.equal(errorName(wrong), 'WrongRecipient')
})

test('SPYX (xStock) pair: keeper converts the charity share to SOL via Jupiter, then donates the SOL', async () => {
  const q = await quoteOf(SPYX)
  await giveTokens(funder.publicKey, q, 10n ** 12n)
  const L = await launchOn(q, { charityBps: 8000, legs: [{ kind: 'wallet', bps: 2000, wallet: Keypair.generate().publicKey }], devBuy: 0n })
  console.log(`  SPYX launch: ${L.mode}, ${L.sizes.join(' + ')} B`)
  const FWD = 5_000_000n // 0.05 SPYX (8 dp) ≈ $36
  await forward(q, L.plan.vault, FWD)
  const quote = { mint: SPYX, program: q.program }
  // convert guards: not the keeper / not Jupiter
  await send([C.splitIx({ mint: L.mint, quote })], [keeper])
  const t0 = await terms(L.mint)
  assert.equal(t0.charityOwed, (FWD * 8000n) / 10000n)
  const vault = L.plan.vault
  const fake = { programId: SystemProgram.programId, keys: [], data: Buffer.alloc(0) }
  const notJup = await send([createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, C.vaultWsol(vault), vault, C.WSOL, new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')), C.convertIx({ keeper: keeper.publicKey, mint: L.mint, quote, amountIn: t0.charityOwed, minOut: 1n, swap: fake })], [keeper], { expectError: true })
  assert.ok(notJup.err, 'a non-Jupiter route is refused')
  const stranger = Keypair.generate()
  await fund(stranger.publicKey, 1)
  const notKeeper = await send([createAssociatedTokenAccountIdempotentInstruction(stranger.publicKey, C.vaultWsol(vault), vault, C.WSOL, new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')), C.convertIx({ keeper: stranger.publicKey, mint: L.mint, quote, amountIn: t0.charityOwed, minOut: 1n, swap: fake })], [stranger], { expectError: true })
  assert.equal(errorName(notKeeper), 'Unauthorized')
  // the real thing: the pass converts through Jupiter and donates the SOL
  const ra = C.relayAccounts(ST_JUDE)
  const relay0 = await tokenBal(ra.debouncerTokenAccount)
  const acts = await runPass(conn, keeper, { send: true, solUsd: 60, quoteUsd: async () => 725, waiting: {}, log: (a) => console.log(`  ${a.what}: ${a.status}${a.detail ? ' (' + a.detail.slice(0, 110) + ')' : ''}`) })
  assert.equal(acts.find((a) => a.what === 'convert to SOL')?.status, 'landed', JSON.stringify(acts))
  assert.equal(acts.find((a) => a.what === 'donate converted SOL')?.status, 'landed', JSON.stringify(acts))
  const t1 = await terms(L.mint)
  assert.equal(t1.charityOwed, 0n)
  assert.equal(t1.charitySolOwed, 0n)
  assert.ok(t1.donatedSol > 0n)
  assert.equal(await tokenBal(ra.debouncerTokenAccount) - relay0, t1.donatedSol, 'the converted SOL reached the relay')
  console.log(`  0.04 SPYX for the charity → ${Number(t1.donatedSol) / 1e9} SOL donated`)
})
