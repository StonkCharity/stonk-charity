/**
 * A local Stonk Charity on a mainnet fork, for checking the site in a real browser:
 *   fork (:8977) with our program + config + lookup table, the API on :8830 against the fork
 *   (gate open, stub sign-in, logos served locally), and preview launches with real logos,
 *   trades, forwards and one armed keeper pass (so donations, burns and owed legs exist).
 *
 *   node --experimental-strip-types test-fork/local-stack.mjs        # then: npm run dev (web on :5650)
 *   stop: Ctrl-C here (stops the API), then test-fork/fork.sh stop
 *
 * Every key here is generated in memory for the fork and never written anywhere.
 */
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { Keypair, PublicKey, SystemProgram } from '@solana/web3.js'
import { conn, fund, installProgram, programDataAddress, send, makeLut, setConfig, rpc } from './harness.mjs'
import * as C from '../lib/charity.ts'
import { planCharityLaunch, freshView, compileLaunch } from '../lib/launch.ts'
import { readFeeConfig, readPool, buyInstructions } from '../lib/launchlab.ts'
import { fetchPricing, fetchThickraise } from '../lib/stonkfun.ts'
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { lutAddresses } from '../lib/lut.ts'
import { runPass } from '../keeper/src/pass.ts'
import { indexOnce } from '../keeper/src/index.ts'

const ROOT = new URL('..', import.meta.url).pathname
const STATE = '/private/tmp/stonk-charity-local'
execFileSync('rm', ['-rf', STATE])
execFileSync('mkdir', ['-p', `${STATE}/logos`])
execFileSync(`${ROOT}test-fork/fork.sh`, ['restart'], { stdio: 'inherit' })

const admin = Keypair.generate(), keeper = Keypair.generate(), claims = Keypair.generate(), trader = Keypair.generate()
for (const k of [admin, keeper, claims, trader]) await fund(k.publicKey, 500)
await installProgram(admin.publicKey)
await setConfig({ admin: admin.publicKey, keeper: keeper.publicKey, claimsSigner: claims.publicKey })
const pricing = await fetchPricing()
const lut = await makeLut(admin, lutAddresses(pricing))

const api = spawn('node', ['--experimental-strip-types', '--no-warnings', 'api/server.mjs'], {
  cwd: ROOT,
  stdio: ['ignore', 'inherit', 'inherit'],
  env: {
    ...process.env, PORT: '8830', SOL_RPC: 'http://127.0.0.1:8977', PUBLIC_URL: 'http://localhost:5650', LAUNCH_GATE: process.env.GATE === '1' ? 'on' : 'off',
    STUB_AUTH: '1', LOGO_SERVE_LOCAL: '1', LOGO_DIR: `${STATE}/logos`, LOGO_PUBLIC_BASE: 'http://127.0.0.1:8830/logos',
    DONATIONS_INDEX: `${STATE}/donations.json`, BURNS_INDEX: `${STATE}/burns.json`, STATUS: `${STATE}/status.json`, MAIN_TOKEN_FILE: `${STATE}/main-token.json`,
    CLAIMS_SIGNER_KEY: JSON.stringify(Array.from(claims.secretKey)), LUT_ADDRESS: lut.key.toBase58(), MAIN_SYMBOL: 'CHARITY',
  },
})
process.on('SIGINT', () => { api.kill(); process.exit(0) })
for (let i = 0; i < 40; i++) { try { if ((await fetch('http://127.0.0.1:8830/api/health')).ok) break } catch {} await new Promise((r) => setTimeout(r, 250)) }

async function upload(path) {
  const r = await fetch('http://127.0.0.1:8830/api/logo', { method: 'POST', body: readFileSync(path) })
  return (await r.json()).url
}
async function meta(o) {
  const r = await fetch('http://127.0.0.1:8830/api/metadata', { method: 'POST', body: JSON.stringify(o) })
  const j = await r.json()
  if (!j.url) throw new Error(JSON.stringify(j))
  return j.url
}
import { createHash } from 'node:crypto'
/** The stub sign-in's id for a handle (api/providers/stub.mjs), so a preview leg is claimable by "alice". */
const stubId = (provider, handle) => BigInt('0x' + createHash('sha256').update(`${provider}:${handle}`).digest('hex').slice(0, 12))
const charities = JSON.parse(readFileSync(`${ROOT}../montra-charity/web/public/charities.json`, 'utf8'))
const pick = (slug) => charities.find((c) => c.s === slug) ?? charities[0]
const logo = await upload(`${ROOT}brand/logo.png`)
process.env.JUPITER_EXCLUDE_DEXES = 'Scorch,BisonFi' // fork only (cannot run on surfpool)
const STONK = new PublicKey('6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx')
const SPYX = new PublicKey('XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W')
const previews = [
  { name: 'Clean Water Coin', symbol: 'WATER', charity: 'charity-water', charityBps: 10000, legs: [], buys: 12 },
  { name: 'Kids First', symbol: 'KIDS', charity: 'st-jude', charityBps: 6000, legs: [{ kind: 'wallet', bps: 2000 }, { kind: 'x', bps: 1000, id: stubId('x', 'alice') }, { kind: 'burn', bps: 1000 }], buys: 6 },
  { name: 'Ocean Cleanup', symbol: 'OCEAN', charity: 'the-ocean-cleanup', charityBps: 8000, legs: [{ kind: 'github', bps: 2000, id: stubId('github', 'alice') }], buys: 3 },
  { name: 'Stonk Paws', symbol: 'PAWS', charity: 'aspca', charityBps: 5000, legs: [{ kind: 'wallet', bps: 5000 }], buys: 1 },
  { name: 'Stonk Kitchen', symbol: 'KITCHEN', charity: 'st-jude', charityBps: 7000, legs: [{ kind: 'wallet', bps: 3000 }], buys: 4, quote: STONK, unit: 5n * 10n ** 12n, fwd: 2n * 10n ** 13n },
  { name: 'Index Fund Hope', symbol: 'HOPE', charity: 'charity-water', charityBps: 9000, legs: [{ kind: 'burn', bps: 1000 }], buys: 2, quote: SPYX, unit: 3_000_000n, fwd: 5_000_000n, thick: true },
]
for (const p of previews) {
  const launcher = Keypair.generate()
  await fund(launcher.publicKey, 50)
  const mint = Keypair.generate()
  const c = pick(p.charity)
  const legs = p.legs.map((l) => (l.kind === 'wallet' ? { ...l, wallet: launcher.publicKey } : l))
  const uri = await meta({ name: p.name, symbol: p.symbol, image: logo, website: 'https://stonkcharity.xyz' })
  const pp = p.quote ? await (p.thick ? fetchThickraise : fetchPricing)(p.quote.toBase58()) : pricing
  const qinfo = p.quote ? await conn.getAccountInfo(p.quote) : null
  if (p.quote) for (const who of [launcher, trader]) await rpc('surfnet_setTokenAccount', [who.publicKey.toBase58(), p.quote.toBase58(), { amount: Number(p.unit * 1000n) }, qinfo.owner.toBase58()])
  const fees = await readFeeConfig(conn, freshView(pp, mint.publicKey, C.vaultPda(mint.publicKey)))
  const plan = planCharityLaunch({ payer: launcher.publicKey, pricing: pp, name: p.name, symbol: p.symbol, uri, devBuy: p.quote ? p.unit : 500_000_000n, configId: C.configIdKey(c.c), charityBps: p.charityBps, legs }, mint, fees)
  const { blockhash } = await conn.getLatestBlockhash()
  if (compileLaunch(plan, launcher.publicKey, mint, blockhash, [lut]).mode === 'atomic') await send(plan.atomicIxs, [launcher, mint], { luts: [lut] })
  else { await send(plan.registerIxs, [launcher, mint]); await send(plan.launchIxs, [launcher, mint], { luts: [lut] }) }
  for (let i = 0; i < p.buys; i++) await send(buyInstructions(trader.publicKey, await readPool(conn, mint.publicKey, p.quote ?? C.WSOL), p.quote ? p.unit : 4_000_000_000n, 0n), [trader])
  if (p.quote) {
    // a StonkFun forward on a token pair: the quote token into the vault's ATA
    const ata = getAssociatedTokenAddressSync(p.quote, plan.vault, true, qinfo.owner)
    const src = getAssociatedTokenAddressSync(p.quote, trader.publicKey, true, qinfo.owner)
    await send([createAssociatedTokenAccountIdempotentInstruction(trader.publicKey, ata, plan.vault, p.quote, qinfo.owner), createTransferCheckedInstruction(src, p.quote, ata, trader.publicKey, p.fwd, qinfo.data.readUInt8(44), [], qinfo.owner)], [trader])
  } else await send([SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: plan.vault, lamports: p.buys * 120_000_000 })], [trader])
  console.log(`preview ${p.symbol} ${mint.publicKey.toBase58()} → ${c.n}`)
}
// ⚠ fork-only: surfpool applies the pre-Nov-2026 rent, so relay accounts funded at today's
// mainnet rent look non-exempt here and the relay refuses. Top them up on the fork only.
// rpc imported at the top
for (const p of previews) void p
const allTerms = await (await import('../lib/read.ts')).readAllTerms(conn)
for (const t of [...allTerms, ...allTerms.filter((x) => !C.isNative(x.quote)).map((x) => ({ ...x, quote: C.SOL_QUOTE }))]) {
  const ra = C.isNative(t.quote) ? C.relayAccounts(t.configId) : C.relayAccounts(t.configId, t.quote.mint, t.quote.program)
  for (const k of [ra.epochTracker, ra.debouncer, ra.debouncerTokenAccount]) {
    const a = await conn.getAccountInfo(k)
    if (!a) continue
    const min = await conn.getMinimumBalanceForRentExemption(a.data.length)
    if (a.lamports < min) await rpc('surfnet_setAccount', [k.toBase58(), { lamports: min }])
  }
}
const actions = await runPass(conn, keeper, { send: true, solUsd: pricing.prices.solUsd, quoteUsd: async (m) => (await fetchPricing(m)).prices.quoteUsd })
console.log(`keeper pass: ${actions.map((a) => `${a.what}=${a.status}`).join(', ')}`)
// one more forward so "not split yet" shows a figure
const ip = await indexOnce(conn, { state: `${STATE}/index-state.json`, donations: `${STATE}/donations.json`, burns: `${STATE}/burns.json` })
console.log(`index: ${ip.donations} donations, ${ip.burns} burns`)
console.log('\nlocal stack up: API http://127.0.0.1:8830 (fork :8977). Start the site with `npm run dev` → http://localhost:5650')
