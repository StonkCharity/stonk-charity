/**
 * The whole money path on a mainnet fork, with real LaunchLab, real StonkFun pricing/platform and
 * the real donate.gg relay: initialize → register → launch (creator = vault) + dev buy → trades →
 * forwards land in the vault → distribute (real donation) → pay wallet leg → claim X leg →
 * burn leg (buy on the curve + burn) → every refusal.
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL } from '@solana/web3.js'
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getMint, NATIVE_MINT } from '@solana/spl-token'
import { conn, assertFork, fund, installProgram, programDataAddress, send, errorName, balance, makeLut, setConfig } from './harness.mjs'
import { lutAddresses, TX_LIMIT } from '../lib/lut.ts'
import * as C from '../lib/charity.ts'
import { planCharityLaunch, freshView, compileLaunch } from '../lib/launch.ts'
import { readPool, readFeeConfig, buyInstructions, quoteBuy, buyExactIn, ataOf } from '../lib/launchlab.ts'
import { fetchPricing } from '../lib/stonkfun.ts'

const ST_JUDE = C.configIdKey('0xdc5048cf6f801b9b9a3d2d671f1869386bd455ec1fd4f2fb181c26985ec4ad46')
const admin = Keypair.generate()
const keeper = Keypair.generate()
const claims = Keypair.generate()
const launcher = Keypair.generate()
const trader = Keypair.generate()
const walletLeg = Keypair.generate().publicKey
const xWinner = Keypair.generate().publicKey
const mint = Keypair.generate()
let pricing, fees, plan, lut

const legs = [
  { kind: 'wallet', bps: 2000, wallet: walletLeg },
  { kind: 'x', bps: 1000, id: 44196397n },
  { kind: 'burn', bps: 1000 },
]

before(async () => {
  await assertFork()
  for (const k of [admin, keeper, claims, launcher, trader]) await fund(k.publicKey, 100)
  await installProgram(admin.publicKey)
  pricing = await fetchPricing()
  lut = await makeLut(admin, lutAddresses(pricing))
})

test('initialize: refused for everyone now that the config exists (as on mainnet since 8 Dec)', async () => {
  // the upgrade-authority gate was proven on forks before the mainnet deploy; with the config live,
  // nobody (not even the upgrade authority) can initialize again
  for (const who of [Keypair.generate(), admin]) {
    await fund(who.publicKey, 1)
    const r = await send([C.initializeIx({ payer: who.publicKey, admin: who.publicKey, keeper: who.publicKey, claimsSigner: who.publicKey, minCharityBps: 5000, programData: programDataAddress })], [who], { expectError: true })
    assert.ok(r.err)
  }
  await setConfig({ admin: admin.publicKey, keeper: keeper.publicKey, claimsSigner: claims.publicKey })
  const cfg = C.decodeConfig((await conn.getAccountInfo(C.configPda())).data)
  assert.ok(cfg.keeper.equals(keeper.publicKey) && cfg.claimsSigner.equals(claims.publicKey) && cfg.minCharityBps === 5000)
})

test('register refuses bad splits', async () => {
  const m = Keypair.generate()
  const cases = [
    [4000, [{ kind: 'wallet', bps: 6000, wallet: walletLeg }], 'CharityShareTooLow'],
    [6000, [{ kind: 'wallet', bps: 3000, wallet: walletLeg }], 'SplitMustAddUp'],
    [6000, [{ kind: 'wallet', bps: 2000, wallet: walletLeg }, { kind: 'wallet', bps: 2000, wallet: walletLeg }], 'DuplicateLeg'],
    [6000, [{ kind: 'burn', bps: 2000 }, { kind: 'burn', bps: 2000 }], 'DuplicateLeg'],
    [6000, [{ kind: 'x', bps: 4000, id: 0n }], 'BadLeg'],
  ]
  for (const [bps, l, want] of cases) {
    const r = await send([C.registerIx({ payer: launcher.publicKey, mint: m.publicKey, configId: ST_JUDE, charityBps: bps, legs: l })], [launcher, m], { expectError: true })
    assert.equal(errorName(r), want, `${bps} ${JSON.stringify(l, (k, v) => (typeof v === 'bigint' ? v.toString() : v))}`)
  }
})

test('register + launch: the pool names the vault as creator; dev buy goes to the launcher', async () => {
  const probe = freshView(pricing, mint.publicKey, C.vaultPda(mint.publicKey))
  fees = await readFeeConfig(conn, probe)
  plan = planCharityLaunch(
    { payer: launcher.publicKey, pricing, name: 'Fork Charity', symbol: 'FORKC', uri: 'https://stonkcharity.xyz/logos/test.json', devBuy: 500_000_000n, configId: ST_JUDE, charityBps: 6000, legs },
    mint,
    fees,
  )
  const r1 = await send(plan.registerIxs, [launcher, mint])
  const ev = C.parseEvents(r1.logs).find((e) => e.name === 'Registered')
  assert.ok(ev && ev.mint.equals(mint.publicKey) && ev.vault.equals(plan.vault))
  const floor = BigInt(await conn.getMinimumBalanceForRentExemption(0))
  assert.equal(await balance(plan.vault), floor, 'vault prepaid exactly its rent floor')

  const r2 = await send(plan.launchIxs, [launcher, mint], { luts: [lut] })
  console.log(`  register tx ${r1.bytes} B, launch+dev buy tx ${r2.bytes} B`)
  assert.ok(r2.bytes <= 1232)
  const view = await readPool(conn, mint.publicKey)
  assert.ok(view.creator.equals(plan.vault), 'pool creator is the vault')
  assert.ok(view.platformId.equals(new PublicKey(pricing.platform.standard)))
  const tok = await conn.getTokenAccountBalance(ataOf(launcher.publicKey, mint.publicKey, TOKEN_2022_PROGRAM_ID))
  assert.equal(BigInt(tok.value.amount), plan.devBuyTokens, 'dev buy delivered exactly the quoted tokens to the launcher')

  // terms are written once: a second register for the same mint fails (account exists / mint exists)
  const again = await send([C.registerIx({ payer: launcher.publicKey, mint: mint.publicKey, configId: ST_JUDE, charityBps: 10000, legs: [] })], [launcher, mint], { expectError: true })
  assert.ok(again.err)
})

test('register refuses once the mint exists', async () => {
  // a mint that already exists on mainnet (USDC) cannot be "pre-registered" — here: our launched mint is covered above;
  // a fresh keypair funded so it "exists" proves the lamports check
  const m = Keypair.generate()
  await fund(m.publicKey, 0.01)
  const r = await send([C.registerIx({ payer: launcher.publicKey, mint: m.publicKey, configId: ST_JUDE, charityBps: 10000, legs: [] })], [launcher, m], { expectError: true })
  assert.equal(errorName(r), 'MintExists')
})

test('split: nothing new is refused; donate: nothing booked is refused', async () => {
  const r = await send([C.splitIx({ mint: mint.publicKey })], [keeper], { expectError: true })
  assert.equal(errorName(r), 'NothingToDistribute')
  const d = await send([C.donateIx({ payer: keeper.publicKey, mint: mint.publicKey, configId: ST_JUDE })], [keeper], { expectError: true })
  assert.equal(errorName(d), 'NothingOwed')
})

let donated1
test('forwards arrive → distribute donates 60% to donate.gg, books 40% to legs', async () => {
  // real trades on the curve
  const view = await readPool(conn, mint.publicKey)
  await send(buyInstructions(trader.publicKey, view, 3n * BigInt(LAMPORTS_PER_SOL), 0n), [trader])
  // StonkFun's forwarder is off chain: model one forward as the plain SOL transfer it is on mainnet
  const fwd = 1_234_567_890n
  const funder = Keypair.generate()
  await fund(funder.publicKey, 5)
  await send([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: plan.vault, lamports: fwd })], [funder])

  const ra = C.relayAccounts(ST_JUDE)
  const before = BigInt((await conn.getTokenAccountBalance(ra.debouncerTokenAccount).catch(() => ({ value: { amount: '0' } }))).value.amount)
  const r = await send(C.distributeIxs({ payer: keeper.publicKey, mint: mint.publicKey, configId: ST_JUDE }), [keeper])
  const evs = C.parseEvents(r.logs)
  const booked = evs.find((e) => e.name === 'Booked')
  const ev = { ...evs.find((e) => e.name === 'Donated'), toLegs: booked.toLegs }
  ev.donated = ev.amount
  const expectLegs = (fwd * 2000n) / 10000n + (fwd * 1000n) / 10000n + (fwd * 1000n) / 10000n
  assert.equal(ev.toLegs, expectLegs)
  assert.equal(ev.donated, fwd - expectLegs)
  donated1 = ev.donated
  const after = BigInt((await conn.getTokenAccountBalance(ra.debouncerTokenAccount)).value.amount)
  assert.equal(after - before, ev.donated, "the relay's vault for St. Jude received exactly the charity share")
  // the relay's own event, with our config id
  assert.ok(r.logs.some((l) => l.includes('Program RLAYHr9TRFcKB2ubYQhspcnXiaGpaVzNQvHytt47RZu success')))
  const t = C.decodeTerms(C.termsPda(mint.publicKey), (await conn.getAccountInfo(C.termsPda(mint.publicKey))).data)
  assert.equal(t.donated, ev.donated)
  assert.deepEqual(t.legs.map((l) => l.owed), [(fwd * 2000n) / 10000n, (fwd * 1000n) / 10000n, (fwd * 1000n) / 10000n])
  assert.equal(await balance(plan.vault), t.floor + expectLegs, 'vault holds floor + owed, nothing else')
  console.log(`  donated ${Number(ev.donated) / 1e9} SOL to St. Jude via donate.gg; distribute tx ${r.bytes} B`)
})

test('a second forward splits only the new money', async () => {
  const funder = Keypair.generate()
  await fund(funder.publicKey, 2)
  await send([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: plan.vault, lamports: 500_000_000 })], [funder])
  const r = await send(C.distributeIxs({ payer: keeper.publicKey, mint: mint.publicKey, configId: ST_JUDE }), [keeper])
  const evs = C.parseEvents(r.logs)
  const b = evs.find((e) => e.name === 'Booked')
  const d = evs.find((e) => e.name === 'Donated')
  assert.equal(b.toCharity + b.toLegs, 500_000_000n)
  assert.equal(d.amount, b.toCharity)
  assert.equal(d.totalDonated, donated1 + d.amount)
})

test('pay_wallet: only to the leg wallet; anyone may push it', async () => {
  const stranger = Keypair.generate()
  await fund(stranger.publicKey, 1)
  const wrong = await send([C.payWalletIx({ mint: mint.publicKey, leg: 0, recipient: stranger.publicKey })], [stranger], { expectError: true })
  assert.equal(errorName(wrong), 'WrongRecipient')
  const notWallet = await send([C.payWalletIx({ mint: mint.publicKey, leg: 1, recipient: walletLeg })], [stranger], { expectError: true })
  assert.equal(errorName(notWallet), 'BadLeg')
  const t0 = C.decodeTerms(C.termsPda(mint.publicKey), (await conn.getAccountInfo(C.termsPda(mint.publicKey))).data)
  await send([C.payWalletIx({ mint: mint.publicKey, leg: 0, recipient: walletLeg })], [stranger])
  // ⛔ a stranger's split + donate moved only what the terms say, so the charity_owed is 0 now
  assert.equal(await balance(walletLeg), t0.legs[0].owed)
  const again = await send([C.payWalletIx({ mint: mint.publicKey, leg: 0, recipient: walletLeg })], [stranger], { expectError: true })
  assert.equal(errorName(again), 'NothingOwed')
})

test('claim_account: needs the claims signer; pays the X leg to the named wallet', async () => {
  const fake = Keypair.generate()
  await fund(fake.publicKey, 1)
  const bad = await send([C.claimAccountIx({ claimsSigner: fake.publicKey, mint: mint.publicKey, leg: 1, recipient: fake.publicKey })], [fake], { expectError: true })
  assert.equal(errorName(bad), 'Unauthorized')
  const t0 = C.decodeTerms(C.termsPda(mint.publicKey), (await conn.getAccountInfo(C.termsPda(mint.publicKey))).data)
  const wrongLeg = await send([C.claimAccountIx({ claimsSigner: claims.publicKey, mint: mint.publicKey, leg: 0, recipient: xWinner })], [claims], { expectError: true })
  assert.equal(errorName(wrongLeg), 'BadLeg')
  await send([C.claimAccountIx({ claimsSigner: claims.publicKey, mint: mint.publicKey, leg: 1, recipient: xWinner })], [claims])
  assert.equal(await balance(xWinner), t0.legs[1].owed)
})

test('burn: keeper only, LaunchLab/CPMM only; buys on the curve and burns every token', async () => {
  const t0 = C.decodeTerms(C.termsPda(mint.publicKey), (await conn.getAccountInfo(C.termsPda(mint.publicKey))).data)
  const owed = t0.legs[2].owed
  const view = await readPool(conn, mint.publicKey)
  const out = quoteBuy(view, fees, owed)
  const swap = buyExactIn(plan.vault, view, owed, (out * 99n) / 100n)
  const prep = [
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ataOf(plan.vault, mint.publicKey, TOKEN_2022_PROGRAM_ID), plan.vault, mint.publicKey, TOKEN_2022_PROGRAM_ID),
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, C.vaultWsol(plan.vault), plan.vault, NATIVE_MINT, TOKEN_PROGRAM_ID),
  ]
  const stranger = Keypair.generate()
  await fund(stranger.publicKey, 1)
  const notKeeper = await send([...prep.map((i) => ({ ...i, keys: i.keys.map((k) => (k.pubkey.equals(keeper.publicKey) ? { ...k, pubkey: stranger.publicKey } : k)) })), C.burnIx({ keeper: stranger.publicKey, mint: mint.publicKey, leg: 2, amountIn: owed, swap })], [stranger], { expectError: true })
  assert.equal(errorName(notKeeper), 'Unauthorized')
  const tooMuch = await send([...prep, C.burnIx({ keeper: keeper.publicKey, mint: mint.publicKey, leg: 2, amountIn: owed + 1n, swap })], [keeper], { expectError: true })
  assert.equal(errorName(tooMuch), 'NothingOwed')
  const wrongProg = { ...swap, programId: SystemProgram.programId }
  const wp = await send([...prep, C.burnIx({ keeper: keeper.publicKey, mint: mint.publicKey, leg: 2, amountIn: owed, swap: wrongProg })], [keeper], { expectError: true })
  assert.equal(errorName(wp), 'WrongSwapProgram')
  // the swap's own amount must equal amount_in (no smuggling a bigger spend)
  const half = buyExactIn(plan.vault, view, owed / 2n, 0n)
  const mismatch = await send([...prep, C.burnIx({ keeper: keeper.publicKey, mint: mint.publicKey, leg: 2, amountIn: owed, swap: half })], [keeper], { expectError: true })
  assert.equal(errorName(mismatch), 'WrongSwap')
  // a sell dressed up as a burn is refused
  const sell = { ...swap, data: Buffer.concat([Buffer.from([0x95, 0x27, 0xde, 0x9b, 0xd3, 0x7c, 0x98, 0x1a]), swap.data.subarray(8)]) }
  const s1 = await send([...prep, C.burnIx({ keeper: keeper.publicKey, mint: mint.publicKey, leg: 2, amountIn: owed, swap: sell })], [keeper], { expectError: true })
  assert.equal(errorName(s1), 'WrongSwap')

  const supply0 = (await getMint(conn, mint.publicKey, 'confirmed', TOKEN_2022_PROGRAM_ID)).supply
  const r = await send([...prep, C.burnIx({ keeper: keeper.publicKey, mint: mint.publicKey, leg: 2, amountIn: owed, swap })], [keeper])
  const ev = C.parseEvents(r.logs).find((e) => e.name === 'Burned')
  assert.equal(ev.spent, owed)
  assert.equal(ev.burned, out)
  const supply1 = (await getMint(conn, mint.publicKey, 'confirmed', TOKEN_2022_PROGRAM_ID)).supply
  assert.equal(supply0 - supply1, out, 'supply fell by exactly what was bought')
  const t1 = C.decodeTerms(C.termsPda(mint.publicKey), (await conn.getAccountInfo(C.termsPda(mint.publicKey))).data)
  assert.equal(t1.legs[2].owed, 0n)
  assert.equal(await balance(plan.vault), t1.floor, 'vault is back to its floor: everything forwarded went where the terms say')
  console.log(`  burn tx ${r.bytes} B, burned ${Number(out) / 1e6} tokens`)
})

test('admin: only rotates roles', async () => {
  const stranger = Keypair.generate()
  await fund(stranger.publicKey, 1)
  const bad = await send([C.setRolesIx({ admin: stranger.publicKey, keeper: stranger.publicKey, claimsSigner: stranger.publicKey })], [stranger], { expectError: true })
  assert.equal(errorName(bad), 'Unauthorized')
})

test('WORST-CASE input size: 32-byte name, 10-byte ticker, real metadata URL, dev buy, 5 legs', async () => {
  const m = Keypair.generate()
  const big = planCharityLaunch(
    {
      payer: launcher.publicKey,
      pricing,
      name: 'W'.repeat(32),
      symbol: 'X'.repeat(10),
      uri: 'https://stonkcharity.xyz/logos/' + 'f'.repeat(64) + '.json',
      devBuy: 2_000_000_000n,
      configId: ST_JUDE,
      charityBps: 5000,
      legs: [
        { kind: 'wallet', bps: 1000, wallet: Keypair.generate().publicKey },
        { kind: 'wallet', bps: 1000, wallet: Keypair.generate().publicKey },
        { kind: 'x', bps: 1000, id: 18446744073709551615n },
        { kind: 'github', bps: 1000, id: 18446744073709551615n },
        { kind: 'burn', bps: 1000 },
      ],
    },
    m,
    fees,
  )
  const r1 = await send(big.registerIxs, [launcher, m])
  const r2 = await send(big.launchIxs, [launcher, m], { luts: [lut] })
  console.log(`  worst case: register ${r1.bytes} B, launch ${r2.bytes} B (limit ${TX_LIMIT})`)
  assert.ok(r1.bytes <= TX_LIMIT && r2.bytes <= TX_LIMIT - 60, 'at least 60 bytes of headroom on the launch')
  const t = C.decodeTerms(C.termsPda(m.publicKey), (await conn.getAccountInfo(C.termsPda(m.publicKey))).data)
  assert.equal(t.legs.length, 5)
  assert.equal(t.legs[3].id, 18446744073709551615n)
})

test('a donation to the WRONG config id cannot be smuggled in: the relay derives its accounts from the terms', async () => {
  const funder = Keypair.generate()
  await fund(funder.publicKey, 1)
  await send([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: plan.vault, lamports: 200_000_000 })], [funder])
  await send([C.splitIx({ mint: mint.publicKey })], [keeper])
  const other = C.configIdKey('0x' + '11'.repeat(32))
  const r = await send([C.donateIx({ payer: keeper.publicKey, mint: mint.publicKey, configId: other })], [keeper], { expectError: true })
  assert.ok(r.err, 'relay accounts for another config are refused')
  const t = C.decodeTerms(C.termsPda(mint.publicKey), (await conn.getAccountInfo(C.termsPda(mint.publicKey))).data)
  assert.ok(t.charityOwed > 0n, 'booked, waiting')
  await send([C.donateIx({ payer: keeper.publicKey, mint: mint.publicKey, configId: ST_JUDE })], [keeper])
  const t2 = C.decodeTerms(C.termsPda(mint.publicKey), (await conn.getAccountInfo(C.termsPda(mint.publicKey))).data)
  assert.equal(t2.charityOwed, 0n)
  assert.equal(t2.donated, t.donated + t.charityOwed)
})


test('ATOMIC launch: register + create + dev buy in one transaction (the usual path)', async () => {
  const m = Keypair.generate()
  const p = planCharityLaunch({ payer: launcher.publicKey, pricing, name: 'Atomic Water', symbol: 'AWATER', uri: 'https://stonkcharity.xyz/logos/' + 'a'.repeat(32) + '.json', devBuy: 1_000_000_000n, configId: ST_JUDE, charityBps: 7500, legs: [{ kind: 'wallet', bps: 2500, wallet: walletLeg }] }, m, fees)
  const { blockhash } = await conn.getLatestBlockhash()
  const c = compileLaunch(p, launcher.publicKey, m, blockhash, [lut])
  assert.equal(c.mode, 'atomic')
  const r = await send(p.atomicIxs, [launcher, m], { luts: [lut] })
  console.log(`  atomic launch ${r.bytes} B`)
  const view = await readPool(conn, m.publicKey)
  assert.ok(view.creator.equals(p.vault))
  const t = C.decodeTerms(C.termsPda(m.publicKey), (await conn.getAccountInfo(C.termsPda(m.publicKey))).data)
  assert.equal(t.charityBps, 7500)
})

test('compileLaunch falls back to two transactions only when the atomic one cannot fit', async () => {
  const m = Keypair.generate()
  const legs = [{ kind: 'wallet', bps: 1000, wallet: Keypair.generate().publicKey }, { kind: 'wallet', bps: 1000, wallet: Keypair.generate().publicKey }, { kind: 'x', bps: 1000, id: 9n }, { kind: 'github', bps: 1000, id: 9n }, { kind: 'burn', bps: 1000 }]
  const p = planCharityLaunch({ payer: launcher.publicKey, pricing, name: 'W'.repeat(32), symbol: 'X'.repeat(10), uri: 'https://stonkcharity.xyz/logos/' + 'f'.repeat(32) + '.json', devBuy: 1_000_000_000n, configId: ST_JUDE, charityBps: 5000, legs }, m, fees)
  const { blockhash } = await conn.getLatestBlockhash()
  const c = compileLaunch(p, launcher.publicKey, m, blockhash, [lut])
  assert.equal(c.mode, 'two')
  assert.ok(c.sizes.every((x) => x <= 1208), String(c.sizes))
})
