import type { LaunchRow } from '../../../lib/read.ts'
import { toConfigHex } from './configId.ts'
import { SOL_MINT, type Route } from './pairs.ts'
import { priceOf, type Prices } from './money.ts'

/**
 * Every Stonk Charity launch, as `/api/launches` serves it (read off the chain by the API and cached
 * there, so one RPC quota serves every visitor). Amounts arrive as strings and become bigints here.
 *
 * ⛔ A failed read is `null`, never an empty list: an empty list is a claim that nothing launched.
 */
export type LegView = {
  kind: 'wallet' | 'x' | 'github' | 'burn'
  bps: number
  wallet?: string
  id?: string
  owed: bigint
  paid: bigint
}

export type Launch = {
  mint: string
  name: string
  symbol: string
  uri: string
  creator: string
  /** base58, as the program stores it. */
  configId: string
  /** The same id as lowercase hex, for the directory. */
  configHex: string
  charityBps: number
  legs: LegView[]
  /** The pair. ⛔ Every amount below (donated, owed, paid, undistributed) is in THIS quote's base units. */
  quote: { mint: string; decimals: number; route: Route }
  donated: bigint
  undistributed: bigint
  charityOwed: bigint
  /** Converted pairs only: SOL the keeper converted for the charity, donated / waiting (lamports). */
  donatedSol: bigint
  charitySolOwed: bigint
  /** Quote per whole token, and the market cap in the quote. Null when unread. */
  priceQuote: number | null
  marketCapQuote: number | null
  stage: 'curve' | 'migrating' | 'graduated'
  progress: number | null
  priceSol: number | null
  supply: bigint
  decimals: number
  marketCapSol: number | null
  registeredAt: number
  poolId: string
}

/** USD per whole unit of each quote mint (null = unread). SOL pairs use `solUsd`. */
export type QuoteUsd = Record<string, number | null>
export type LaunchesAnswer = { launches: Launch[]; solUsd: number | null; quoteUsd: QuoteUsd; stale: boolean; at: number | null }

const big = (v: unknown): bigint => {
  try { return typeof v === 'string' || typeof v === 'number' ? BigInt(v) : 0n } catch { return 0n }
}
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** A row without a quote (an older API) is a SOL pair, as every launch was before program v2. */
function parseQuote(q: unknown): Launch['quote'] {
  const x = q as { mint?: unknown; decimals?: unknown; route?: unknown } | null | undefined
  if (!x || typeof x.mint !== 'string' || x.mint === SOL_MINT) return { mint: SOL_MINT, decimals: 9, route: 'native' }
  const d = Number(x.decimals)
  return {
    mint: x.mint,
    decimals: Number.isInteger(d) && d >= 0 && d <= 18 ? d : 0,
    route: x.route === 'direct' ? 'direct' : 'convert',
  }
}

function parseQuoteUsd(v: unknown): QuoteUsd {
  const out: QuoteUsd = {}
  if (!v || typeof v !== 'object') return out
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : null
  return out
}

export function parseLaunch(r: LaunchRow): Launch | null {
  if (!r || typeof r.mint !== 'string') return null
  const legs: LegView[] = (Array.isArray(r.legs) ? r.legs : []).map((l) => ({
    kind: (['wallet', 'x', 'github', 'burn'].includes(l.kind) ? l.kind : 'wallet') as LegView['kind'],
    bps: Number(l.bps) || 0,
    ...(l.wallet ? { wallet: l.wallet } : {}),
    ...(l.id !== undefined ? { id: String(l.id) } : {}),
    owed: big(l.owed),
    paid: big(l.paid),
  }))
  return {
    mint: r.mint,
    name: String(r.name ?? ''),
    symbol: String(r.symbol ?? ''),
    uri: String(r.uri ?? ''),
    creator: String(r.creator ?? ''),
    configId: String(r.configId ?? ''),
    configHex: toConfigHex(String(r.configId ?? '')) ?? '',
    charityBps: Number(r.charityBps) || 0,
    legs,
    quote: parseQuote(r.quote),
    donated: big(r.donated),
    undistributed: big(r.undistributed),
    charityOwed: big(r.charityOwed),
    donatedSol: big(r.donatedSol),
    charitySolOwed: big(r.charitySolOwed),
    priceQuote: num(r.priceQuote) ?? num(r.priceSol),
    marketCapQuote: num(r.marketCapQuote) ?? num(r.marketCapSol),
    stage: r.stage === 'graduated' || r.stage === 'migrating' ? r.stage : 'curve',
    progress: num(r.progress),
    priceSol: num(r.priceSol),
    supply: big(r.supply),
    decimals: Number(r.decimals) || 0,
    marketCapSol: num(r.marketCapSol),
    registeredAt: Number(r.registeredAt) || 0,
    poolId: String(r.poolId ?? ''),
  }
}

export function parseLaunches(raw: unknown): LaunchesAnswer | null {
  if (!raw || typeof raw !== 'object') return null
  const b = raw as { ok?: unknown; launches?: unknown; solUsd?: unknown; quoteUsd?: unknown; stale?: unknown; at?: unknown }
  if (b.ok !== true || !Array.isArray(b.launches)) return null
  return {
    launches: (b.launches as LaunchRow[]).map(parseLaunch).filter((x): x is Launch => x !== null),
    solUsd: num(b.solUsd) && (b.solUsd as number) > 0 ? (b.solUsd as number) : null,
    quoteUsd: parseQuoteUsd(b.quoteUsd),
    stale: b.stale === true,
    at: num(b.at),
  }
}

export async function fetchLaunches(): Promise<LaunchesAnswer | null> {
  try {
    const r = await fetch('/api/launches', { cache: 'no-store' })
    if (!r.ok) return null
    return parseLaunches(await r.json())
  } catch {
    return null
  }
}

/** Market cap in USD (the cap in its quote × that quote's USD price), or null. ⛔ Never a made-up zero. */
export function capUsd(l: Pick<Launch, 'marketCapQuote' | 'quote'>, prices: Prices): number | null {
  const usd = priceOf(prices, l.quote.mint)
  if (l.marketCapQuote === null || usd === null || !(l.marketCapQuote > 0)) return null
  return l.marketCapQuote * usd
}

export const isGraduated = (l: Pick<Launch, 'stage'>) => l.stage !== 'curve'

/** Newest first. */
export const byNewest = (a: Launch, b: Launch) => b.registeredAt - a.registeredAt

/** The launches made by one wallet, newest first. ⛔ No wallet means no rows, never everyone's. */
export function launchesBy(all: Launch[], who: string | null): Launch[] {
  if (!who) return []
  return all.filter((l) => l.creator === who).sort(byNewest)
}

/** The legs that pay one wallet on one launch (amounts in the launch's quote units). */
export function walletLegs(l: Launch, who: string | null) {
  if (!who) return []
  return l.legs.map((leg, i) => ({ leg, i })).filter((x) => x.leg.kind === 'wallet' && x.leg.wallet === who)
}
