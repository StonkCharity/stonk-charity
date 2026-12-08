/**
 * A PREVIEW of Stonk Charity as it would look in use, on a mainnet fork, for the operator to look at
 * in their own browser: our own $CHARITY (launched from a stand-in wallet; the REAL watcher opens the
 * gate and copies its image), then ten charity launches on SOL, USDC, STONK and an xStock, some on
 * the $20K start, with trades, StonkFun-style forwards, one armed keeper pass (donations, a
 * conversion, wallet payouts, burns) and the indexer.
 *
 *   node --experimental-strip-types test-fork/preview.mjs     then   npm run dev   → http://localhost:5650
 * Every key here is generated in memory for the fork and never written anywhere.
 */
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { Keypair, PublicKey, SystemProgram } from '@solana/web3.js'
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { getPdaLaunchpadAuth, getPdaLaunchpadVaultId, initializeWithToken2022 } from '@raydium-io/raydium-sdk-v2'
import BN from 'bn.js'
import { conn, fund, installProgram, send, makeLut, setConfig, rpc } from './harness.mjs'
import * as C from '../lib/charity.ts'
import { planCharityLaunch, freshView, compileLaunch } from '../lib/launch.ts'
import { readFeeConfig, readPool, buyInstructions, LAUNCHLAB_PROGRAM, poolIdFor } from '../lib/launchlab.ts'
import { fetchPricing, fetchThickraise } from '../lib/stonkfun.ts'
import { lutAddresses } from '../lib/lut.ts'
import { runPass } from '../keeper/src/pass.ts'
import { indexOnce } from '../keeper/src/index.ts'

const ROOT = new URL('..', import.meta.url).pathname
const STATE = '/private/tmp/stonk-charity-preview'
const API = 'http://127.0.0.1:8830'
execFileSync('rm', ['-rf', STATE])
mkdirSync(`${STATE}/logos`, { recursive: true })
execFileSync(`${ROOT}test-fork/fork.sh`, ['restart'], { stdio: 'inherit' })
process.env.JUPITER_EXCLUDE_DEXES = 'Scorch,BisonFi' // fork only

const SOL = C.WSOL
const USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const STONK = new PublicKey('6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx')
const SPYX = new PublicKey('XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W')
const admin = Keypair.generate(), keeper = Keypair.generate(), trader = Keypair.generate(), owner = Keypair.generate()
for (const k of [admin, keeper, trader, owner]) await fund(k.publicKey, 1000)
await installProgram(admin.publicKey)
await setConfig({ admin: admin.publicKey, keeper: keeper.publicKey, claimsSigner: admin.publicKey })
const solPricing = await fetchPricing()
const lut = await makeLut(admin, lutAddresses(solPricing))
const stubId = (provider, handle) => BigInt('0x' + createHash('sha256').update(`${provider}:${handle}`).digest('hex').slice(0, 12))

const env = {
  ...process.env, PORT: '8830', SOL_RPC: 'http://127.0.0.1:8977', PUBLIC_URL: 'http://localhost:5650', LAUNCH_GATE: 'on', STUB_AUTH: '1', LOGO_SERVE_LOCAL: '1',
  LOGO_DIR: `${STATE}/logos`, LOGO_PUBLIC_BASE: `${API}/logos`, STATE_DIR: STATE, DONATIONS_INDEX: `${STATE}/donations.json`, BURNS_INDEX: `${STATE}/burns.json`,
  STATUS: `${STATE}/status.json`, MAIN_TOKEN_FILE: `${STATE}/main-token.json`, CLAIMS_SIGNER_KEY: JSON.stringify(Array.from(admin.secretKey)),
  LUT_ADDRESS: lut.key.toBase58(), MAIN_SYMBOL: 'CHARITY', MAIN_WALLET: owner.publicKey.toBase58(), WATCH_POLL_MS: '1200',
}
const api = spawn('node', ['--experimental-strip-types', '--no-warnings', 'api/server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'inherit', 'inherit'] })
process.on('SIGINT', () => { api.kill(); process.exit(0) })
for (let i = 0; i < 40; i++) { try { if ((await fetch(`${API}/api/health`)).ok) break } catch {} await new Promise((r) => setTimeout(r, 250)) }

/** content-addressed file in the store (what /api/logo and /api/metadata write) */
function store(bytes, ext) {
  const name = `${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}.${ext}`
  writeFileSync(`${STATE}/logos/${name}`, bytes)
  return `${API}/logos/${name}`
}
const logo = (n) => store(readFileSync(`${ROOT}test-fork/preview-logos/${n}.png`), 'png')
const meta = (name, symbol, image, description) => store(Buffer.from(JSON.stringify({ name, symbol, description, image, external_url: 'https://stonkcharity.xyz', properties: { category: 'image', files: [{ uri: image, type: 'image/png' }] } })), 'json')

// ---- 1. our own $CHARITY, as the operator would launch it on StonkFun; the REAL watcher opens the gate
const watcher = spawn('node', ['--experimental-strip-types', '--no-warnings', 'keeper/run.ts', 'watch'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
let wlog = ''
watcher.stdout.on('data', (d) => (wlog += d))
await new Promise((r) => setTimeout(r, 3000))
const cMint = Keypair.generate()
{
  const p = solPricing
  const poolId = poolIdFor(cMint.publicKey, SOL)
  const ix = initializeWithToken2022(
    LAUNCHLAB_PROGRAM, owner.publicKey, owner.publicKey, new PublicKey(p.curve.configId), new PublicKey(p.platform.standard), getPdaLaunchpadAuth(LAUNCHLAB_PROGRAM).publicKey,
    poolId, cMint.publicKey, SOL, getPdaLaunchpadVaultId(LAUNCHLAB_PROGRAM, poolId, cMint.publicKey).publicKey, getPdaLaunchpadVaultId(LAUNCHLAB_PROGRAM, poolId, SOL).publicKey,
    new PublicKey(p.quote.tokenProgram), 6, 'Stonk Charity', 'CHARITY', meta('Stonk Charity', 'CHARITY', logo('CHARITY'), 'The launchpad where every token gives to charity.'),
    { type: 'ConstantCurve', totalSellA: new BN(p.curve.totalSellA), migrateType: 'cpmm', supply: new BN(p.curve.supply), totalFundRaisingB: new BN(p.raise.raw) },
    new BN(0), new BN(0), new BN(0), 0, undefined, new PublicKey(p.allowConfig.standard), new PublicKey(p.curveRule.standard),
  )
  await send([ix], [owner, cMint])
  for (let i = 0; i < 6; i++) await send(buyInstructions(trader.publicKey, await readPool(conn, cMint.publicKey, SOL), 3_000_000_000n, 0n), [trader])
}
for (let i = 0; i < 40 && !(await (await fetch(`${API}/api/site`)).json()).launchOpen; i++) await new Promise((r) => setTimeout(r, 250))
console.log(`$CHARITY ${cMint.publicKey.toBase58()} → gate: ${(await (await fetch(`${API}/api/site`)).json()).launchOpen ? 'OPEN' : 'still closed'}`)

// ---- 2. charity launches
const charities = JSON.parse(readFileSync(`${ROOT}web/public/charities.json`, 'utf8'))
const ch = (slug) => charities.find((c) => c.s === slug)
const W = (bps) => ({ kind: 'wallet', bps, wallet: Keypair.generate().publicKey })
const previews = [
  { sym: 'WATER', name: 'Clean Water Coin', charity: 'charity-water', bps: 10000, legs: [], quote: SOL, buys: 14, unit: 4_000_000_000n, fwd: 1_900_000_000n, desc: 'Every trade funds clean water projects.' },
  { sym: 'KIDS', name: 'Kids First', charity: 'st-jude', bps: 6000, legs: [W(2000), { kind: 'x', bps: 1000, id: stubId('x', 'alice') }, { kind: 'burn', bps: 1000 }], quote: SOL, buys: 9, unit: 4_000_000_000n, fwd: 1_100_000_000n },
  { sym: 'OCEAN', name: 'Ocean Guardians', charity: 'american-friends-of-the-ocean-cleanup-foundation', bps: 8000, legs: [{ kind: 'github', bps: 2000, id: stubId('github', 'alice') }], quote: USDC, buys: 6, unit: 400_000_000n, fwd: 900_000_000n },
  { sym: 'PAWS', name: 'Stonk Paws', charity: 'american-society-for-the-prevention-of-cruelty-to-animals', bps: 5000, legs: [W(5000)], quote: SOL, buys: 2, unit: 2_000_000_000n, fwd: 90_000_000n },
  { sym: 'BREAD', name: 'Daily Bread', charity: 'feeding-america', bps: 7000, legs: [W(3000)], quote: STONK, thick: true, buys: 5, unit: 30_000_000_000_000n, fwd: 9_000_000_000_000n },
  { sym: 'TREES', name: 'Plant a Tree', charity: 'trees-for-the-future-inc', bps: 10000, legs: [], quote: SOL, thick: true, buys: 6, unit: 15_000_000_000n, fwd: 1_400_000_000n },
  { sym: 'HOPE', name: 'Index Fund Hope', charity: 'direct-relief', bps: 9000, legs: [{ kind: 'burn', bps: 1000 }], quote: SPYX, buys: 3, unit: 3_000_000n, fwd: 6_000_000n },
  { sym: 'BOOKS', name: 'Books for All', charity: 'room-to-read', bps: 7500, legs: [W(2500)], quote: SOL, buys: 4, unit: 3_000_000_000n, fwd: 600_000_000n },
  { sym: 'MEALS', name: 'Million Meals', charity: 'feeding-america', bps: 10000, legs: [], quote: USDC, buys: 4, unit: 300_000_000n, fwd: 450_000_000n },
  { sym: 'CURE', name: 'Cure Coin', charity: 'american-cancer-society', bps: 8500, legs: [{ kind: 'x', bps: 1500, id: stubId('x', 'bob') }], quote: SOL, buys: 7, unit: 4_000_000_000n, fwd: 1_300_000_000n },
]
for (const p of previews) {
  const launcher = Keypair.generate()
  await fund(launcher.publicKey, 100)
  const mint = Keypair.generate()
  const c = ch(p.charity)
  if (!c) throw new Error(`no charity ${p.charity}`)
  const native = p.quote.equals(SOL)
  const qinfo = native ? null : await conn.getAccountInfo(p.quote)
  if (!native) for (const who of [launcher, trader]) await rpc('surfnet_setTokenAccount', [who.publicKey.toBase58(), p.quote.toBase58(), { amount: Number(p.unit * 40n) }, qinfo.owner.toBase58()])
  const pricing = await (p.thick ? fetchThickraise : fetchPricing)(p.quote.toBase58())
  const fees = await readFeeConfig(conn, freshView(pricing, mint.publicKey, C.vaultPda(mint.publicKey)))
  const uri = meta(p.name, p.sym, logo(p.sym), p.desc ?? `${p.name} gives its trading fees to ${c.n}.`)
  const plan = planCharityLaunch({ payer: launcher.publicKey, pricing, name: p.name, symbol: p.sym, uri, devBuy: p.unit / 2n, configId: C.configIdKey(c.c), charityBps: p.bps, legs: p.legs }, mint, fees)
  const { blockhash } = await conn.getLatestBlockhash()
  if (compileLaunch(plan, launcher.publicKey, mint, blockhash, [lut]).mode === 'atomic') await send(plan.atomicIxs, [launcher, mint], { luts: [lut] })
  else { await send(plan.registerIxs, [launcher, mint]); await send(plan.launchIxs, [launcher, mint], { luts: [lut] }) }
  for (let i = 0; i < p.buys; i++) await send(buyInstructions(trader.publicKey, await readPool(conn, mint.publicKey, p.quote), p.unit, 0n), [trader])
  // a StonkFun forward: SOL natively, any other quote into the vault's token account
  if (native) await send([SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: plan.vault, lamports: p.fwd })], [trader])
  else {
    const ata = getAssociatedTokenAddressSync(p.quote, plan.vault, true, qinfo.owner)
    const src = getAssociatedTokenAddressSync(p.quote, trader.publicKey, true, qinfo.owner)
    await send([createAssociatedTokenAccountIdempotentInstruction(trader.publicKey, ata, plan.vault, p.quote, qinfo.owner), createTransferCheckedInstruction(src, p.quote, ata, trader.publicKey, p.fwd, qinfo.data.readUInt8(44), [], qinfo.owner)], [trader])
  }
  console.log(`  $${p.sym.padEnd(6)} ${mint.publicKey.toBase58()} → ${c.n}${p.thick ? ' ($20K start)' : ''}`)
}

// fork only: relay accounts funded at today's mainnet rent look non-exempt under surfpool's older rent
for (const t of await (await import('../lib/read.ts')).readAllTerms(conn)) {
  for (const q of C.isNative(t.quote) ? [C.SOL_QUOTE] : [t.quote, C.SOL_QUOTE]) {
    const ra = C.relayAccounts(t.configId, q.mint, q.program)
    for (const k of [ra.epochTracker, ra.debouncer, ra.debouncerTokenAccount]) {
      const a = await conn.getAccountInfo(k)
      if (!a) continue
      const min = await conn.getMinimumBalanceForRentExemption(a.data.length)
      if (a.lamports < min) await rpc('surfnet_setAccount', [k.toBase58(), { lamports: min }])
    }
  }
}
const prices = new Map()
const actions = await runPass(conn, keeper, { send: true, solUsd: solPricing.prices.solUsd, quoteUsd: async (m) => { if (!prices.has(m)) prices.set(m, (await fetchPricing(m)).prices.quoteUsd); return prices.get(m) } })
console.log('keeper pass:', actions.map((a) => `${a.what}=${a.status}`).join(', '))
const ix = await indexOnce(conn, { state: `${STATE}/index-state.json`, donations: `${STATE}/donations.json`, burns: `${STATE}/burns.json` })
console.log(`index: ${ix.donations} donations, ${ix.burns} burns`)
console.log(`watcher: ${wlog.split('\n').filter((l) => /✅|image/.test(l)).join(' | ')}`)
console.log('\nPREVIEW UP: API http://127.0.0.1:8830 on fork :8977. Run `npm run dev` → http://localhost:5650')
