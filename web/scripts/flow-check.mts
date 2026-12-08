/**
 * READ-ONLY check of the launch flow against the local fork API: context, plan, compile, simulate. Never signs or sends.
 * Usage (dev server running): node --experimental-strip-types web/scripts/flow-check.mts [origin] [quoteMint] [standard|thick]
 * Prints, per split shape: the mode (one or two transactions), their sizes and the simulation verdict.
 */
const ORIGIN = process.argv[2] ?? 'http://127.0.0.1:5650'
import { Connection, Keypair, PublicKey } from '@solana/web3.js'
;(globalThis as any).location = { origin: ORIGIN }
const flow = await import('../src/lib/launchFlow.ts')
const { toLegs } = await import('../src/lib/remainder.ts')
const origFetch = globalThis.fetch
globalThis.fetch = ((u: any, i: any) => origFetch(typeof u === 'string' && u.startsWith('/') ? ORIGIN + u : u, i)) as any
const conn = new Connection(ORIGIN + '/api/rpc', 'confirmed')
const site = await (await fetch('/api/site')).json()
const QUOTE = process.argv[3] ?? 'So11111111111111111111111111111111111111112'
const CURVE = (process.argv[4] === 'thick' ? 'thick' : 'standard') as 'standard' | 'thick'
const ctx = await flow.loadContext(conn, site.config.lut, await flow.fetchPricing(QUOTE, CURVE), CURVE)
console.log('luts', ctx.luts.length, 'creatorFeeRate', ctx.fees.creatorFeeRate.toString(), 'startUsd', ctx.pricing.marketCap.startUsd)
console.log('1% of supply costs', flow.lamportsForPercent(ctx, 1)?.toString(), 'lamports; 1 SOL buys', flow.tokensForLamports(ctx, 1_000_000_000n)?.toString())
const payer = new PublicKey('HCBx6VWkJ4AX2bhwdcwuZsrSMsHnG8CkRuA4wtx3rZvb')
console.log('payer balance', await conn.getBalance(payer))
const W = () => Keypair.generate().publicKey.toBase58()
const rec = (n: number, kind = 'wallet') => Array.from({ length: n }, (_, i) => ({ id: String(i), kind, value: W(), resolved: kind === 'wallet' ? null : { provider: kind, id: String(1000 + i), handle: 'h', name: 'h', avatar: null }, bps: 0 }))
const even = (r: any) => { const legs = (r.burn.on ? 1 : 0) + r.recipients.length; const each = Math.floor(100 / legs); let i = 0; const take = () => (i++ === 0 ? 100 - each * (legs - 1) : each) * 100; return { burn: r.burn.on ? { on: true, bps: take() } : r.burn, recipients: r.recipients.map((x: any) => ({ ...x, bps: take() })) } }
for (const [label, rem, charity, dev] of [
  ['100% charity, no dev buy', { burn: { on: false, bps: 0 }, recipients: [] }, 10000, 0n],
  ['50% + 1 wallet, 0.5 SOL dev', even({ burn: { on: false, bps: 0 }, recipients: rec(1) }), 5000, 500_000_000n],
  ['50% + burn + 4 wallets, 0.5 SOL dev', even({ burn: { on: true, bps: 0 }, recipients: rec(4) }), 5000, 500_000_000n],
  ['60% + 5 X accounts, no dev', even({ burn: { on: false, bps: 0 }, recipients: rec(5, 'x') }), 6000, 0n],
] as const) {
  const input = { payer, name: 'A'.repeat(32), symbol: 'ABCDEFGHIJ', uri: 'https://stonkcharity.xyz/logos/0123456789abcdef0123456789abcdef.json', devBuy: dev, configId: flow.configIdKey('EFkxeBY3YAGRN3iZzE3dSA68ALGP3DeP1HoQuHdwVg4b'), charityBps: charity, legs: charity < 10000 ? toLegs(rem as any, charity) : [] }
  const probs = flow.problems(ctx, input)
  if (probs.length) { console.log(label, 'PROBLEMS', probs); continue }
  try {
    const p = flow.prepare(ctx, input)
    const sim = await flow.simulateAll(conn, ctx, p)
    console.log(label, '->', p.mode, p.sizes, 'devTokens', p.devBuyTokens?.toString() ?? null, 'sim:', sim ?? 'would run')
  } catch (e) { console.log(label, 'ERR', (e as Error).message) }
}
