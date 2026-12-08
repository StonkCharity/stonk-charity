import { DASH, fmtUnits, short } from './format.ts'
import { pairByMint, SOL_MINT, type Pair } from './pairs.ts'
import type { Launch, QuoteUsd } from './launches.ts'
import type { Donation } from './donations.ts'

/**
 * Amounts in many tokens, shown and summed honestly.
 *
 * ⛔⛔ BASE UNITS OF DIFFERENT TOKENS ARE NEVER ADDED. A launch paired with USDC books micro-USDC, one
 * paired with an xStock books 1e-8 shares, one on SOL books lamports. Each amount is formatted with
 * ITS asset's decimals and symbol; anything summed across launches is summed in USD.
 * ⛔ An unread price is not zero: a launch whose quote is unpriced shows a dash for its USD and is
 * COUNTED as unpriced in a total, never added as $0 without saying so.
 */
export type Prices = { solUsd: number | null; quoteUsd: QuoteUsd }
export const NO_PRICES: Prices = { solUsd: null, quoteUsd: {} }

export type Asset = { mint: string; symbol: string; decimals: number }
export const SOL_ASSET: Asset = { mint: SOL_MINT, symbol: 'SOL', decimals: 9 }

const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0

/** USD per whole unit of `mint`, or null when unread. */
export function priceOf(p: Prices, mint: string): number | null {
  if (mint === SOL_MINT) return ok(p.solUsd) ? p.solUsd : null
  const v = p.quoteUsd[mint]
  return ok(v) ? v : null
}

/** Base units → USD, or null when the amount or the price is unread. Display only. */
export function unitsUsd(v: bigint | null, decimals: number, usd: number | null): number | null {
  if (v === null || !ok(usd)) return null
  return (Number(v) / 10 ** decimals) * usd
}

export const assetUsd = (v: bigint | null, a: Asset, p: Prices) => unitsUsd(v, a.decimals, priceOf(p, a.mint))

/** "1.2345 USDC". `null` (unread) is the dash alone. */
export function fmtAmount(v: bigint | null, a: Pick<Asset, 'symbol' | 'decimals'>, maxFraction = 4): string {
  return v === null ? DASH : `${fmtUnits(v, a.decimals, maxFraction)} ${a.symbol}`
}

/** A launch's quote as an asset: decimals from the chain (the row), symbol from the pair list. */
export function launchAsset(l: Pick<Launch, 'quote'>, pairs: readonly Pair[] | null | undefined): Asset {
  if (l.quote.mint === SOL_MINT) return SOL_ASSET
  return { mint: l.quote.mint, symbol: pairByMint(pairs, l.quote.mint)?.symbol ?? short(l.quote.mint), decimals: l.quote.decimals }
}

/**
 * Everything one launch has donated, in USD: the quote part plus SOL converted for the charity.
 * 0 when nothing was donated; null when something was but a needed price is unread.
 */
export function donatedUsd(l: Pick<Launch, 'quote' | 'donated' | 'donatedSol'>, p: Prices): number | null {
  let usd = 0
  if (l.donated > 0n) {
    const v = unitsUsd(l.donated, l.quote.decimals, priceOf(p, l.quote.mint))
    if (v === null) return null
    usd += v
  }
  if (l.donatedSol > 0n) {
    const v = unitsUsd(l.donatedSol, 9, priceOf(p, SOL_MINT))
    if (v === null) return null
    usd += v
  }
  return usd
}

/** A sum in USD, with how many non-zero items could not be priced (so a total never hides a gap). */
export type UsdSum = { usd: number; unpriced: number }

export function sumUsd(values: (number | null)[]): UsdSum {
  let usd = 0
  let unpriced = 0
  for (const v of values) {
    if (v === null) unpriced += 1
    else usd += v
  }
  return { usd, unpriced }
}

/** Donated across launches, in USD. */
export const totalDonatedUsd = (ls: Pick<Launch, 'quote' | 'donated' | 'donatedSol'>[], p: Prices): UsdSum =>
  sumUsd(ls.map((l) => donatedUsd(l, p)))

/**
 * The asset a donation reached donate.gg in: WSOL is SOL (native, or converted by the keeper);
 * anything else is the launch's own quote (decimals from its row, symbol from the pair list).
 */
export function donationAsset(r: Pick<Donation, 'asset' | 'mint'>, launches: readonly Pick<Launch, 'mint' | 'quote'>[], pairs: readonly Pair[] | null | undefined): Asset | null {
  if (r.asset === SOL_MINT) return SOL_ASSET
  const l = launches.find((x) => x.mint === r.mint && x.quote.mint === r.asset) ?? launches.find((x) => x.quote.mint === r.asset)
  const pair = pairByMint(pairs, r.asset)
  const decimals = l?.quote.decimals ?? pair?.decimals
  if (decimals === undefined) return null
  return { mint: r.asset, symbol: pair?.symbol ?? short(r.asset), decimals }
}

/** Base units per asset. Summing within ONE asset is honest; the map keeps assets apart. */
export function totalsByAsset(rows: readonly Pick<Donation, 'asset' | 'lamports'>[]): Map<string, bigint> {
  const m = new Map<string, bigint>()
  for (const r of rows) m.set(r.asset, (m.get(r.asset) ?? 0n) + r.lamports)
  return m
}

/** Donations in USD, each at its own asset's price. A row whose asset is unknown counts as unpriced. */
export function donationsUsd(rows: readonly Pick<Donation, 'asset' | 'lamports' | 'mint'>[], assetOf: (r: Pick<Donation, 'asset' | 'mint'>) => Asset | null, p: Prices): UsdSum {
  return sumUsd(rows.filter((r) => r.lamports > 0n).map((r) => {
    const a = assetOf(r)
    return a ? assetUsd(r.lamports, a, p) : null
  }))
}
