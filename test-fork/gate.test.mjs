/**
 * The launch gate, end to end on a fork, with the REAL api and the REAL watcher process:
 *   a stranger's copycat CHARITY → ignored; the operator's CHARITY launched BEFORE arming → ignored;
 *   the operator's CHARITY after arming (on a NON-SOL pair, signed by the operator but paid by a
 *   different fee payer, like StonkFun's own site can do) → gate opens, record has the pool and
 *   quote, the image lands in our own store, and it is timed.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Keypair, PublicKey } from '@solana/web3.js'
import { TOKEN_2022_PROGRAM_ID } from '@solana/spl-token'
import { getPdaLaunchpadAuth, getPdaLaunchpadVaultId, initializeWithToken2022 } from '@raydium-io/raydium-sdk-v2'
import BN from 'bn.js'
import { conn, assertFork, fund, send } from './harness.mjs'
import { LAUNCHLAB_PROGRAM, poolIdFor } from '../lib/launchlab.ts'
import { fetchPricing } from '../lib/stonkfun.ts'

const ROOT = new URL('..', import.meta.url).pathname
const STATE = mkdtempSync(join(tmpdir(), 'stonk-gate-'))
const operator = Keypair.generate(), stranger = Keypair.generate(), feePayer = Keypair.generate()
const STONK = new PublicKey('6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx') // a real StonkFun quote
let api, watcher, imageUrl, metaUri
const procs = []
const env = {
  ...process.env, SOL_RPC: 'http://127.0.0.1:8977', STATE_DIR: STATE, MAIN_TOKEN_FILE: join(STATE, 'main-token.json'),
  LOGO_DIR: join(STATE, 'logos'), LOGO_PUBLIC_BASE: 'http://127.0.0.1:8831/logos', PORT: '8831', PUBLIC_URL: 'http://localhost:5651',
  LOGO_SERVE_LOCAL: '1', LAUNCH_GATE: 'on', MAIN_WALLET: operator.publicKey.toBase58(), MAIN_SYMBOL: 'CHARITY', WATCH_POLL_MS: '1200',
}

/** A plain StonkFun-shaped create (creator = the operator), on any quote. */
async function launch({ signer, payer, quote, symbol, uri }) {
  const p = await fetchPricing(quote.toBase58())
  const mint = Keypair.generate()
  const poolId = poolIdFor(mint.publicKey, quote)
  const ix = initializeWithToken2022(
    LAUNCHLAB_PROGRAM, payer.publicKey, signer.publicKey, new PublicKey(p.curve.configId), new PublicKey(p.platform.standard), getPdaLaunchpadAuth(LAUNCHLAB_PROGRAM).publicKey,
    poolId, mint.publicKey, quote, getPdaLaunchpadVaultId(LAUNCHLAB_PROGRAM, poolId, mint.publicKey).publicKey, getPdaLaunchpadVaultId(LAUNCHLAB_PROGRAM, poolId, quote).publicKey,
    new PublicKey(p.quote.tokenProgram), 6, 'Stonk Charity', symbol, uri,
    { type: 'ConstantCurve', totalSellA: new BN(p.curve.totalSellA), migrateType: 'cpmm', supply: new BN(p.curve.supply), totalFundRaisingB: new BN(p.raise.raw) },
    new BN(0), new BN(0), new BN(0), 0, undefined, new PublicKey(p.allowConfig.standard), new PublicKey(p.curveRule.standard),
  )
  // the operator SIGNS even when somebody else pays (an extra signer key on the ix)
  if (!signer.publicKey.equals(payer.publicKey)) ix.keys.push({ pubkey: signer.publicKey, isSigner: true, isWritable: false })
  const signers = signer.publicKey.equals(payer.publicKey) ? [payer, mint] : [payer, mint, signer]
  const r = await send([ix], signers)
  return { mint: mint.publicKey, sig: r.sig }
}

const site = async () => (await fetch('http://127.0.0.1:8831/api/site')).json()

before(async () => {
  await assertFork()
  for (const k of [operator, stranger, feePayer]) await fund(k.publicKey, 20)
  api = spawn('node', ['--experimental-strip-types', '--no-warnings', 'api/server.mjs'], { cwd: ROOT, env, stdio: 'ignore' })
  procs.push(api)
  for (let i = 0; i < 40; i++) { try { if ((await fetch('http://127.0.0.1:8831/api/health')).ok) break } catch {} await new Promise((r) => setTimeout(r, 250)) }
  // our token's image + metadata, served by the API like StonkFun's own host would
  const logo = readFileSync(join(ROOT, 'brand/logo-original.png'))
  const up = await (await fetch('http://127.0.0.1:8831/api/logo', { method: 'POST', body: logo })).json().catch(() => null)
  imageUrl = up?.url
  metaUri = 'http://127.0.0.1:8831/logos/' // filled below
})
after(() => procs.forEach((p) => p.kill()))

test('closed before anything', async () => {
  const s = await site()
  assert.equal(s.launchOpen, false)
  assert.equal(s.token, null)
  // the closed gate refuses uploads, so the test token's image is placed in the store directly
  assert.equal(imageUrl, undefined)
})

test('copycat + pre-arming launches are ignored; the real one opens the gate fast, any pair', async () => {
  // image + metadata the way a StonkFun launch publishes them (written straight into the store)
  const { createHash } = await import('node:crypto')
  const { mkdirSync, writeFileSync } = await import('node:fs')
  const logo = readFileSync(join(ROOT, 'brand/logo-original.png'))
  const name = createHash('sha256').update(logo).digest('hex').slice(0, 32)
  mkdirSync(env.LOGO_DIR, { recursive: true })
  writeFileSync(join(env.LOGO_DIR, `${name}.png`), logo)
  const meta = Buffer.from(JSON.stringify({ name: 'Stonk Charity', symbol: 'CHARITY', image: `http://127.0.0.1:8831/logos/${name}.png` }))
  const mname = createHash('sha256').update(meta).digest('hex').slice(0, 32)
  writeFileSync(join(env.LOGO_DIR, `${mname}.json`), meta)
  const uri = `http://127.0.0.1:8831/logos/${mname}.json`

  // launched by the operator BEFORE the watcher is armed → must be ignored
  const early = await launch({ signer: operator, payer: operator, quote: STONK, symbol: 'CHARITY', uri })
  watcher = spawn('node', ['--experimental-strip-types', '--no-warnings', 'keeper/run.ts', 'watch'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
  procs.push(watcher)
  let log = ''
  watcher.stdout.on('data', (d) => (log += d))
  watcher.stderr.on('data', (d) => (log += d))
  await new Promise((r) => setTimeout(r, 4000))
  // a stranger's copycat CHARITY → ignored
  await launch({ signer: stranger, payer: stranger, quote: STONK, symbol: 'CHARITY', uri })
  // the operator's wallet, but a different ticker → ignored
  await launch({ signer: operator, payer: operator, quote: STONK, symbol: 'OTHER', uri })
  await new Promise((r) => setTimeout(r, 3500))
  assert.equal((await site()).launchOpen, false, `still closed: ${log}`)

  // THE launch: operator signs, somebody else pays, STONK pair
  const t0 = Date.now()
  const real = await launch({ signer: operator, payer: feePayer, quote: STONK, symbol: 'CHARITY', uri })
  let s
  for (let i = 0; i < 60; i++) {
    s = await site()
    if (s.launchOpen) break
    await new Promise((r) => setTimeout(r, 250))
  }
  const ms = Date.now() - t0
  console.log(`  gate open ${ms} ms after the launch confirmed (watcher polls every 1.2 s)`)
  assert.equal(s.launchOpen, true, log)
  assert.equal(s.token.mint, real.mint.toBase58(), 'the REAL one, not the early or the copycat')
  assert.notEqual(s.token.mint, early.mint.toBase58())
  assert.equal(s.token.pool, poolIdFor(real.mint, STONK).toBase58())
  assert.equal(s.token.quoteMint, STONK.toBase58())
  assert.equal(s.token.symbol, 'CHARITY')
  assert.ok(ms < 6000, `opened in ${ms} ms`)
  // the image arrives right after
  for (let i = 0; i < 40 && !(await site()).token.image; i++) await new Promise((r) => setTimeout(r, 250))
  const img = (await site()).token.image
  assert.match(img, /^http:\/\/127\.0\.0\.1:8831\/logos\/[0-9a-f]{32}\.png$/)
  const served = Buffer.from(await (await fetch(img)).arrayBuffer())
  assert.ok(served.equals(readFileSync(join(ROOT, 'brand/logo-original.png'))), 'our store serves the exact image')
  assert.ok(existsSync(join(STATE, 'kick')), 'keeper kicked')
  console.log('  ' + log.trim().split('\n').filter((l) => /✅|image/.test(l)).join('\n  '))
})
