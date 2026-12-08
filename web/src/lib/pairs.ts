/**
 * The quotes a launch can pair with, from `/api/pairs` (StonkFun's launchable LaunchLab pairs, each
 * read off the chain by our API for its decimals, token program and donation route).
 *
 * The route says how the charity's share of a pair reaches donate.gg:
 *   'native'  SOL itself;
 *   'direct'  the token as is (donate.gg's relay takes it);
 *   'convert' the keeper converts it to SOL first (donate.gg refuses the token).
 *
 * ⛔ A failed read is `null`, never an empty list: SOL alone stays launchable either way.
 */
export type Route = 'native' | 'direct' | 'convert'
export type Pair = {
  mint: string
  symbol: string
  name: string
  category: string
  logo: string | null
  decimals: number
  /** The quote's token program (classic SPL or Token-2022). */
  program: string
  route: Route
}

export const SOL_MINT = 'So11111111111111111111111111111111111111112'
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
export const SOL_PAIR: Pair = { mint: SOL_MINT, symbol: 'SOL', name: 'Solana', category: 'solana', logo: null, decimals: 9, program: TOKEN_PROGRAM, route: 'native' }

/** StonkFun's category keys, in the order its own launch page lists them. */
export const CATEGORIES: readonly (readonly [string, string])[] = [
  ['solana', 'Solana'],
  ['currency', 'Currencies'],
  ['xstock', 'xStocks'],
  ['prestock', 'PreStocks'],
  ['tessera', 'Tessera'],
  ['backpack', 'Backpack'],
  ['basket', 'Baskets'],
  ['leverage', 'Leverage'],
  ['collectible', 'Collectibles'],
  ['custom', 'Custom'],
]
const LABEL = new Map(CATEGORIES)
export const categoryLabel = (c: string) => LABEL.get(c) ?? (c ? c[0]!.toUpperCase() + c.slice(1) : 'Other')

/** StonkFun serves pair logos from its own host, often as a path. Only https or such a path renders. */
export function pairLogo(logo: string | null | undefined): string | null {
  const v = (logo ?? '').trim()
  if (!v) return null
  if (v.startsWith('/') && !v.startsWith('//')) return `https://stonkfun.xyz${v}`
  return /^https:\/\//i.test(v) ? v : null
}

const ROUTES = new Set<Route>(['native', 'direct', 'convert'])

export function parsePairs(body: unknown): Pair[] | null {
  const b = body as { ok?: unknown; pairs?: unknown } | null
  if (!b || b.ok !== true || !Array.isArray(b.pairs)) return null
  const out: Pair[] = []
  const seen = new Set<string>()
  for (const x of b.pairs as Record<string, unknown>[]) {
    if (!x || typeof x.mint !== 'string' || typeof x.symbol !== 'string' || seen.has(x.mint)) continue
    const decimals = Number(x.decimals)
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) continue
    const native = x.mint === SOL_MINT
    const route = native ? 'native' : ROUTES.has(x.route as Route) && x.route !== 'native' ? (x.route as Route) : null
    if (!route) continue
    seen.add(x.mint)
    out.push({
      mint: x.mint,
      symbol: native ? 'SOL' : x.symbol,
      name: String(x.name ?? x.symbol),
      category: native ? 'solana' : String(x.category ?? 'custom'),
      logo: pairLogo(x.logo as string | null),
      decimals,
      program: String(x.program ?? TOKEN_PROGRAM),
      route,
    })
  }
  /* SOL is always there and always first. */
  const sol = out.find((p) => p.mint === SOL_MINT)
  return [sol ? { ...SOL_PAIR, logo: sol.logo } : SOL_PAIR, ...out.filter((p) => p.mint !== SOL_MINT)]
}

export async function fetchPairs(): Promise<Pair[] | null> {
  try {
    const r = await fetch('/api/pairs', { cache: 'no-store' })
    if (!r.ok) return null
    return parsePairs(await r.json())
  } catch {
    return null
  }
}

export const pairByMint = (pairs: readonly Pair[] | null | undefined, mint: string): Pair | undefined =>
  mint === SOL_MINT ? (pairs?.find((p) => p.mint === SOL_MINT) ?? SOL_PAIR) : pairs?.find((p) => p.mint === mint)

export type PairGroup = { key: string; label: string; pairs: Pair[] }

/**
 * Pairs grouped by category in StonkFun's order, filtered by a search on symbol, name or mint.
 * With a search, exact symbol matches lead their group, then symbol prefixes, then the rest.
 */
export function groupPairs(pairs: readonly Pair[], query = ''): PairGroup[] {
  const q = query.trim().toLowerCase()
  const rank = (p: Pair) => {
    const s = p.symbol.toLowerCase()
    if (!q) return 0
    if (s === q || p.mint.toLowerCase() === q) return 0
    if (s.startsWith(q)) return 1
    if (s.includes(q) || p.name.toLowerCase().includes(q)) return 2
    if (q.length >= 4 && p.mint.toLowerCase().startsWith(q)) return 3
    return -1
  }
  const groups = new Map<string, Pair[]>()
  for (const p of pairs) {
    if (rank(p) < 0) continue
    const key = LABEL.has(p.category) ? p.category : 'custom'
    const g = groups.get(key) ?? []
    g.push(p)
    groups.set(key, g)
  }
  const out: PairGroup[] = []
  for (const [key, label] of CATEGORIES) {
    const g = groups.get(key)
    if (!g?.length) continue
    out.push({ key, label, pairs: q ? g.map((p, i) => ({ p, i, r: rank(p) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.p) : g })
  }
  return out
}

/** One plain line: how the charity's share of a launch paired with this quote is donated. */
export function routeLine(route: Route, symbol: string): string {
  if (route === 'convert') return 'Converted to SOL, then donated'
  return `Donated as ${route === 'native' ? 'SOL' : symbol}`
}
