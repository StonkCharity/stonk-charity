import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DASH, parseUnits, parseSol } from '../src/lib/format.ts'
import { parseLaunches } from '../src/lib/launches.ts'
import { parseDonations, totalLamports } from '../src/lib/donations.ts'
import { parsePairs, groupPairs, routeLine, pairLogo, pairByMint, SOL_MINT } from '../src/lib/pairs.ts'
import {
  priceOf, unitsUsd, fmtAmount, launchAsset, donatedUsd, totalDonatedUsd, donationAsset, donationsUsd, totalsByAsset, SOL_ASSET,
} from '../src/lib/money.ts'
import { indexByCharity, statFor } from '../src/lib/charityStats.ts'

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const NVDA = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh'
const CFG = '11111111111111111111111111111111'

const row = (o = {}) => ({
  mint: 'M1111111111111111111111111111111111111111', name: 'Water', symbol: 'WATER', uri: '', creator: 'C', configId: CFG,
  charityBps: 10000, legs: [], donated: '0', donatedSol: '0', charitySolOwed: '0', undistributed: '0', charityOwed: '0',
  stage: 'curve', progress: 0, priceQuote: null, marketCapQuote: null, priceSol: null, marketCapSol: null,
  supply: '1000000000000000', decimals: 6, registeredAt: 1, poolId: 'P',
  quote: { mint: SOL_MINT, decimals: 9, route: 'native' }, ...o,
})

const PAIRS = parsePairs({ ok: true, pairs: [
  { mint: NVDA, symbol: 'NVDAX', name: 'NVIDIA', category: 'xstock', logo: '/api/asset/quote-logo/x?v=1', decimals: 8, program: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', route: 'convert' },
  { mint: USDC, symbol: 'USDC', name: 'USD Coin', category: 'currency', logo: 'https://x.test/usdc.png', decimals: 6, program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', route: 'direct' },
  { mint: SOL_MINT, symbol: 'WSOL', name: 'Wrapped SOL', category: 'solana', logo: null, decimals: 9, program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', route: 'native' },
  { mint: 'Bad1111111111111111111111111111111111111111', symbol: 'BAD', category: 'custom', decimals: 'x', route: 'direct' },
] })

test('typed amounts parse in the QUOTE\'s decimals, exactly', () => {
  assert.equal(parseUnits('1.5', 6), 1_500_000n)
  assert.equal(parseUnits('0.00000001', 8), 1n)
  assert.equal(parseUnits('0.000000001', 8), null, 'more decimals than the token has')
  assert.equal(parseUnits('12', 0), 12n)
  assert.equal(parseUnits('1.2', 0), null)
  assert.equal(parseUnits('', 6), 0n)
  assert.equal(parseSol('0.1'), 100_000_000n)
})

test('pairs: SOL first and always present, junk dropped, StonkFun logo paths made absolute', () => {
  assert.equal(PAIRS[0].mint, SOL_MINT)
  assert.equal(PAIRS[0].symbol, 'SOL', 'wrapped SOL is shown as SOL')
  assert.equal(PAIRS.length, 3)
  assert.equal(pairByMint(PAIRS, NVDA).logo, 'https://stonkfun.xyz/api/asset/quote-logo/x?v=1')
  assert.equal(pairLogo('javascript:alert(1)'), null)
  assert.equal(pairLogo('//evil.test/x.png'), null)
  assert.equal(parsePairs({ ok: false }), null, 'unreadable is null, never an empty list')
  assert.equal(pairByMint(null, SOL_MINT).symbol, 'SOL', 'SOL is known even before the list reads')
})

test('pairs group in StonkFun\'s category order and search by symbol, name or mint', () => {
  assert.deepEqual(groupPairs(PAIRS).map((g) => g.label), ['Solana', 'Currencies', 'xStocks'])
  assert.deepEqual(groupPairs(PAIRS, 'nvidia').flatMap((g) => g.pairs.map((p) => p.symbol)), ['NVDAX'])
  assert.deepEqual(groupPairs(PAIRS, 'usd').flatMap((g) => g.pairs.map((p) => p.symbol)), ['USDC'])
  assert.deepEqual(groupPairs(PAIRS, NVDA.slice(0, 8)).flatMap((g) => g.pairs.map((p) => p.symbol)), ['NVDAX'])
  assert.deepEqual(groupPairs(PAIRS, 'zzzz'), [])
})

test('route copy: one plain line per route', () => {
  assert.equal(routeLine('native', 'SOL'), 'Donated as SOL')
  assert.equal(routeLine('direct', 'USDC'), 'Donated as USDC')
  assert.equal(routeLine('convert', 'NVDAX'), 'Converted to SOL, then donated')
  for (const r of ['native', 'direct', 'convert']) assert.doesNotMatch(routeLine(r, 'X'), /--|—|#/)
})

test('⛔ every launch amount uses ITS quote\'s decimals and symbol', () => {
  const [sol, usdc, nvda] = parseLaunches({ ok: true, launches: [
    row({ donated: '1500000000' }),
    row({ mint: 'U', quote: { mint: USDC, decimals: 6, route: 'direct' }, donated: '1500000' }),
    row({ mint: 'N', quote: { mint: NVDA, decimals: 8, route: 'convert' }, donated: '0', donatedSol: '2000000000' }),
  ] }).launches
  assert.equal(fmtAmount(sol.donated, launchAsset(sol, PAIRS)), '1.5 SOL')
  assert.equal(fmtAmount(usdc.donated, launchAsset(usdc, PAIRS)), '1.5 USDC')
  assert.equal(launchAsset(nvda, PAIRS).decimals, 8)
  assert.equal(launchAsset(nvda, PAIRS).symbol, 'NVDAX')
  assert.equal(launchAsset(nvda, null).symbol, 'Xsc9…9qEh', 'no pair list: the mint, never a wrong symbol')
  assert.equal(fmtAmount(null, SOL_ASSET), DASH)
})

test('⛔ a row without a quote (older API) is a SOL pair', () => {
  const { quote, marketCapQuote } = parseLaunches({ ok: true, launches: [{ ...row(), quote: undefined, marketCapSol: 50 }] }).launches[0]
  assert.deepEqual(quote, { mint: SOL_MINT, decimals: 9, route: 'native' })
  assert.equal(marketCapQuote, 50)
})

test('⛔⛔ totals are summed in USD, never by adding different tokens\' base units', () => {
  const ls = parseLaunches({ ok: true, solUsd: 100, quoteUsd: { [USDC]: 1, [NVDA]: 180 }, launches: [
    row({ donated: '1000000000' }),                                                                         // 1 SOL = $100
    row({ mint: 'U', quote: { mint: USDC, decimals: 6, route: 'direct' }, donated: '5000000' }),            // 5 USDC = $5
    row({ mint: 'N', quote: { mint: NVDA, decimals: 8, route: 'convert' }, donatedSol: '500000000' }),      // 0.5 SOL converted = $50
  ] })
  const prices = { solUsd: ls.solUsd, quoteUsd: ls.quoteUsd }
  const t = totalDonatedUsd(ls.launches, prices)
  assert.equal(t.usd, 155)
  assert.equal(t.unpriced, 0)
  // the base units alone would add to 1,505,000,000 + nothing sensible
  assert.notEqual(t.usd, Number(ls.launches.reduce((n, l) => n + l.donated, 0n)))
})

test('⛔ an unread price is a dash for that launch and counted apart in a total, never $0', () => {
  const ls = parseLaunches({ ok: true, solUsd: 100, quoteUsd: { [USDC]: null }, launches: [
    row({ donated: '1000000000' }),
    row({ mint: 'U', quote: { mint: USDC, decimals: 6, route: 'direct' }, donated: '5000000' }),
    row({ mint: 'Z', quote: { mint: USDC, decimals: 6, route: 'direct' } }),
  ] })
  const prices = { solUsd: ls.solUsd, quoteUsd: ls.quoteUsd }
  assert.equal(priceOf(prices, USDC), null)
  assert.equal(donatedUsd(ls.launches[1], prices), null, 'donated but unpriced: unknown')
  assert.equal(donatedUsd(ls.launches[2], prices), 0, 'nothing donated is a real zero')
  assert.deepEqual(totalDonatedUsd(ls.launches, prices), { usd: 100, unpriced: 1 })
  assert.equal(unitsUsd(5_000_000n, 6, null), null)
  assert.equal(unitsUsd(5_000_000n, 6, 0), null, 'a zero price is unread, not free')
  const i = indexByCharity(ls.launches, (l) => donatedUsd(l, prices))
  assert.deepEqual(statFor(i, ls.launches[0].configHex), { launches: 3, donatedUsd: 100, unpriced: 1 })
})

test('donations feed: each row formats in its asset; WSOL is SOL', () => {
  const launches = parseLaunches({ ok: true, launches: [
    row({ mint: 'U', quote: { mint: USDC, decimals: 6, route: 'direct' } }),
    row({ mint: 'N', quote: { mint: NVDA, decimals: 8, route: 'convert' } }),
  ] }).launches
  const d = parseDonations({ ok: true, complete: true, rows: [
    { mint: 'U', configId: CFG, asset: USDC, lamports: '2500000', tx: 'a', slot: 3 },
    { mint: 'N', configId: CFG, asset: SOL_MINT, lamports: '1000000000', tx: 'b', slot: 2 },
    { mint: 'S', configId: CFG, lamports: '500000000', tx: 'c', slot: 1 },
  ] })
  assert.equal(d.rows[2].asset, SOL_MINT, 'a row without an asset is SOL (every pre-v2 donation)')
  const assetOf = (r) => donationAsset(r, launches, PAIRS)
  assert.equal(fmtAmount(d.rows[0].lamports, assetOf(d.rows[0])), '2.5 USDC')
  assert.equal(fmtAmount(d.rows[1].lamports, assetOf(d.rows[1])), '1 SOL')
  assert.equal(totalLamports(d.rows), 1_500_000_000n, 'the SOL total counts SOL rows only')
  assert.deepEqual([...totalsByAsset(d.rows)], [[USDC, 2_500_000n], [SOL_MINT, 1_500_000_000n]])
  assert.deepEqual(donationsUsd(d.rows, assetOf, { solUsd: 100, quoteUsd: { [USDC]: 1 } }), { usd: 152.5, unpriced: 0 })
  assert.deepEqual(donationsUsd(d.rows, assetOf, { solUsd: null, quoteUsd: { [USDC]: 1 } }), { usd: 2.5, unpriced: 2 })
  assert.equal(donationAsset({ mint: 'Q', asset: 'Unknown111111111111111111111111111111111111' }, launches, PAIRS), null, 'unknown decimals: not guessed')
})
