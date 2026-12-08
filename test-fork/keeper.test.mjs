/**
 * The keeper, ARMED, on a fork: a real launch through the atomic path, real trades on the curve, a
 * forward into the vault, then one keeper pass must split + donate, pay the wallet leg and burn the
 * burn leg (in ≤1% chunks); the X leg waits for its claim. Then the indexer must list the donation
 * and the burn from our program's own events, and a second pass must do nothing.
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Keypair, SystemProgram } from '@solana/web3.js'
import { conn, assertFork, fund, installProgram, programDataAddress, send, makeLut, balance, setConfig } from './harness.mjs'
import * as C from '../lib/charity.ts'
import { planCharityLaunch, freshView, compileLaunch } from '../lib/launch.ts'
import { readFeeConfig, readPool, buyInstructions } from '../lib/launchlab.ts'
import { fetchPricing } from '../lib/stonkfun.ts'
import { lutAddresses } from '../lib/lut.ts'
import { readLaunches } from '../lib/read.ts'
import { runPass } from '../keeper/src/pass.ts'
import { indexOnce } from '../keeper/src/index.ts'

const ST_JUDE = C.configIdKey('0xdc5048cf6f801b9b9a3d2d671f1869386bd455ec1fd4f2fb181c26985ec4ad46')
const admin = Keypair.generate(), keeper = Keypair.generate(), launcher = Keypair.generate(), trader = Keypair.generate()
const walletLeg = Keypair.generate().publicKey
const mint = Keypair.generate()
let pricing, lut, plan

before(async () => {
  await assertFork()
  for (const k of [admin, keeper, launcher, trader]) await fund(k.publicKey, 200)
  await installProgram(admin.publicKey)
  await setConfig({ admin: admin.publicKey, keeper: keeper.publicKey, claimsSigner: admin.publicKey })
  pricing = await fetchPricing()
  lut = await makeLut(admin, lutAddresses(pricing))
})

test('launch (two transactions), trade, forward', async () => {
  const fees = await readFeeConfig(conn, freshView(pricing, mint.publicKey, C.vaultPda(mint.publicKey)))
  plan = planCharityLaunch({ payer: launcher.publicKey, pricing, name: 'Keeper Water', symbol: 'KWATER', uri: 'https://stonkcharity.xyz/logos/' + 'b'.repeat(32) + '.json', devBuy: 1_000_000_000n, configId: ST_JUDE, charityBps: 6000, legs: [{ kind: 'wallet', bps: 2000, wallet: walletLeg }, { kind: 'x', bps: 1000, id: 1234n }, { kind: 'burn', bps: 1000 }] }, mint, fees)
  const { blockhash } = await conn.getLatestBlockhash()
  const mode = compileLaunch(plan, launcher.publicKey, mint, blockhash, [lut]).mode
  assert.equal(mode, 'two', '3 extra recipients + a dev buy do not fit one transaction')
  await send(plan.registerIxs, [launcher, mint])
  await send(plan.launchIxs, [launcher, mint], { luts: [lut] })
  for (let i = 0; i < 3; i++) {
    const view = await readPool(conn, mint.publicKey)
    await send(buyInstructions(trader.publicKey, view, 5_000_000_000n, 0n), [trader])
  }
  const f = Keypair.generate()
  await fund(f.publicKey, 10)
  await send([SystemProgram.transfer({ fromPubkey: f.publicKey, toPubkey: plan.vault, lamports: 3_000_000_000 })], [f])
})

test('the site lists it with the right numbers', async () => {
  const rows = await readLaunches(conn, { platform: pricing.platform.standard })
  const row = rows.find((r) => r.mint === mint.publicKey.toBase58())
  assert.ok(row, 'listed')
  assert.equal(row.name, 'Keeper Water')
  assert.equal(row.symbol, 'KWATER')
  assert.equal(row.undistributed, '3000000000')
  assert.equal(row.stage, 'curve')
  assert.ok(row.marketCapSol > 0 && row.progress > 0)
})

let actions
test('one armed keeper pass: split + donate, pay wallet leg, burn (chunked), X waits', async () => {
  const w0 = await balance(walletLeg)
  actions = await runPass(conn, keeper, { send: true, log: (a) => console.log(`  ${a.what}: ${a.status}${a.detail ? ' ' + a.detail : ''}`) })
  const by = (w) => actions.find((a) => a.what.startsWith(w))
  assert.equal(by('split + donate').status, 'landed')
  assert.equal(by('pay wallet').status, 'landed')
  assert.equal(by('burn').status, 'landed')
  const t = C.decodeTerms(C.termsPda(mint.publicKey), (await conn.getAccountInfo(C.termsPda(mint.publicKey))).data)
  assert.equal(t.donated, 1_800_000_000n)
  assert.equal(t.charityOwed, 0n)
  assert.equal(await balance(walletLeg) - w0, 600_000_000n)
  assert.equal(t.legs[1].owed, 300_000_000n, 'the X leg waits for its claim')
  assert.ok(t.legs[2].paid > 0n, 'burn leg spent')
  console.log(`  burn leg: spent ${Number(t.legs[2].paid) / 1e9} SOL, still owed ${Number(t.legs[2].owed) / 1e9} (1% cap)`)
})

test('the indexer lists the donation and the burn from our events', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stonk-index-'))
  const files = { state: join(dir, 's.json'), donations: join(dir, 'd.json'), burns: join(dir, 'b.json') }
  const r = await indexOnce(conn, files)
  assert.equal(r.complete, true)
  const d = JSON.parse(readFileSync(files.donations, 'utf8'))
  const row = d.rows.find((x) => x.mint === mint.publicKey.toBase58())
  assert.equal(row.lamports, '1800000000')
  assert.equal(row.configId, ST_JUDE.toBase58())
  const b = JSON.parse(readFileSync(files.burns, 'utf8'))
  assert.ok(b.rows.some((x) => x.mint === mint.publicKey.toBase58() && BigInt(x.burned) > 0n))
  const again = await indexOnce(conn, files)
  assert.equal(JSON.parse(readFileSync(files.donations, 'utf8')).rows.length, d.rows.length, 'a rerun adds nothing')
  assert.equal(again.complete, true)
})

test('a second pass right after does nothing but continue the burn', async () => {
  const a2 = await runPass(conn, keeper, { send: true })
  assert.ok(!a2.some((a) => a.what.includes('donate') || a.what.includes('pay wallet')), JSON.stringify(a2))
})

test('a dry pass signs nothing', async () => {
  const f = Keypair.generate()
  await fund(f.publicKey, 2)
  await send([SystemProgram.transfer({ fromPubkey: f.publicKey, toPubkey: plan.vault, lamports: 500_000_000 })], [f])
  const t0 = C.decodeTerms(C.termsPda(mint.publicKey), (await conn.getAccountInfo(C.termsPda(mint.publicKey))).data)
  const a = await runPass(conn, keeper, { send: false })
  assert.ok(a.some((x) => x.status === 'dry'))
  const t1 = C.decodeTerms(C.termsPda(mint.publicKey), (await conn.getAccountInfo(C.termsPda(mint.publicKey))).data)
  assert.equal(t1.donated, t0.donated)
})

test('$10 rule: under $10 the charity share is held (legs still split), over $10 it goes, 24 h sends a small one', async () => {
  const f = Keypair.generate()
  await fund(f.publicKey, 5)
  // the previous test left 0.5 SOL unsplit (a dry pass signs nothing): clear it first
  await runPass(conn, keeper, { send: true, solUsd: 60, waiting: {} })
  const tA = C.decodeTerms(C.termsPda(mint.publicKey), (await conn.getAccountInfo(C.termsPda(mint.publicKey))).data)
  // 0.05 SOL forwarded → charity 60% = 0.03 SOL = $1.80 at $60: held
  await send([SystemProgram.transfer({ fromPubkey: f.publicKey, toPubkey: plan.vault, lamports: 50_000_000 })], [f])
  const waiting = {}
  const a1 = await runPass(conn, keeper, { send: true, solUsd: 60, waiting })
  assert.ok(a1.some((a) => a.what.startsWith('split (charity share held') && a.status === 'landed'), JSON.stringify(a1))
  const tB = C.decodeTerms(C.termsPda(mint.publicKey), (await conn.getAccountInfo(C.termsPda(mint.publicKey))).data)
  assert.equal(tB.donated, tA.donated, 'nothing donated under $10')
  assert.equal(tB.charityOwed, 30_000_000n, 'booked for the charity, waiting')
  assert.ok(waiting[mint.publicKey.toBase58()] > 0, 'the wait clock started')
  // a second pass a minute later: still held
  const a2 = await runPass(conn, keeper, { send: true, solUsd: 60, waiting, now: Date.now() + 60_000 })
  assert.ok(!a2.some((a) => a.what.includes('donate')))
  // 24 h later it goes ($1.80 ≥ $1)
  const a3 = await runPass(conn, keeper, { send: true, solUsd: 60, waiting, now: Date.now() + 25 * 3600_000 })
  assert.ok(a3.some((a) => a.what === 'donate' && a.status === 'landed'), JSON.stringify(a3))
  const tC = C.decodeTerms(C.termsPda(mint.publicKey), (await conn.getAccountInfo(C.termsPda(mint.publicKey))).data)
  assert.equal(tC.donated, tA.donated + 30_000_000n)
  assert.equal(waiting[mint.publicKey.toBase58()], undefined, 'clock cleared')
  // 0.3 SOL forwarded → charity 0.18 SOL = $10.80: goes at once, in the same pass as the split
  await send([SystemProgram.transfer({ fromPubkey: f.publicKey, toPubkey: plan.vault, lamports: 300_000_000 })], [f])
  const a4 = await runPass(conn, keeper, { send: true, solUsd: 60, waiting })
  assert.ok(a4.some((a) => a.what === 'split + donate' && a.status === 'landed'), JSON.stringify(a4))
})

test('the trigger kicks a pass when a charity share crosses $10, and stays quiet below', async () => {
  const { spawn } = await import('node:child_process')
  const { existsSync, mkdtempSync: mk } = await import('node:fs')
  const dir = mk(join(tmpdir(), 'stonk-trigger-'))
  const p = spawn('node', ['--experimental-strip-types', '--no-warnings', 'keeper/run.ts', 'trigger'], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, SOL_RPC: 'http://127.0.0.1:8977', STATE_DIR: dir, TRIGGER_POLL_MS: '1000' }, stdio: 'ignore' })
  try {
    await runPass(conn, keeper, { send: true, solUsd: 60, waiting: {} }) // vault clean
    const f = Keypair.generate()
    await fund(f.publicKey, 5)
    await send([SystemProgram.transfer({ fromPubkey: f.publicKey, toPubkey: plan.vault, lamports: 20_000_000 })], [f]) // $0.72 for the charity
    await new Promise((r) => setTimeout(r, 4000))
    assert.equal(existsSync(join(dir, 'kick')), false, 'no kick under $10')
    await send([SystemProgram.transfer({ fromPubkey: f.publicKey, toPubkey: plan.vault, lamports: 400_000_000 })], [f]) // now ~ $15
    let kicked = false
    for (let i = 0; i < 20 && !kicked; i++) { await new Promise((r) => setTimeout(r, 500)); kicked = existsSync(join(dir, 'kick')) }
    assert.ok(kicked, 'kicked once over $10')
  } finally {
    p.kill()
  }
})
