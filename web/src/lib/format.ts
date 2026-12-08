/**
 * Every figure on the site goes through here.
 *
 * ⛔⛔ PINNED TO en-US. `toLocaleString()` with no argument follows the machine's regional settings
 * and has rendered 2705 as "2.705" on this stack. A figure that reads as a decimal to some visitors
 * and an integer to others is worse than either.
 *
 * ⛔⛔ A READ THAT FAILED IS NOT ZERO. Callers pass `null` for "not read" and get {@link DASH}; only a
 * real `0n` prints as 0.
 *
 * ⚠ SOL amounts are formatted from the bigint, TRUNCATED, never via a float that rounds up: a donation
 * shown as more than the chain says is the one direction that must never happen by accident.
 */
export const DASH = '–'
export const LAMPORTS = 1_000_000_000n

/** Grouped whole part + truncated fraction, exact, from a base-unit bigint. */
export function fmtUnits(v: bigint, decimals: number, maxFraction = 4): string {
  const neg = v < 0n
  const a = neg ? -v : v
  const scale = 10n ** BigInt(decimals)
  const whole = a / scale
  const frac = (a % scale).toString().padStart(decimals, '0').slice(0, Math.max(0, maxFraction)).replace(/0+$/, '')
  if (whole === 0n && !frac && a > 0n) return `${neg ? '-' : ''}<0.${'0'.repeat(Math.max(0, maxFraction - 1))}1`
  const w = whole.toLocaleString('en-US')
  return `${neg ? '-' : ''}${w}${frac ? `.${frac}` : ''}`
}

/** Lamports as SOL. `null` (unread) renders the dash. */
export const fmtSol = (lamports: bigint | null, maxFraction = 4): string =>
  lamports === null ? DASH : fmtUnits(lamports, 9, maxFraction)

/** Lamports to USD at `solUsd`, or null when either side is unknown. Display only. */
export function usdOf(lamports: bigint | null, solUsd: number | null): number | null {
  if (lamports === null || solUsd === null || !Number.isFinite(solUsd) || solUsd <= 0) return null
  return (Number(lamports) / 1e9) * solUsd
}

/** Plain dollars with cents, for money that was actually given. */
export function fmtUsd(usd: number | null): string {
  if (usd === null || !Number.isFinite(usd)) return DASH
  if (usd > 0 && usd < 0.01) return '<$0.01'
  return `$${usd.toLocaleString('en-US', { minimumFractionDigits: usd >= 1000 ? 0 : 2, maximumFractionDigits: usd >= 1000 ? 0 : 2 })}`
}

/** Compact dollars for market caps: $812, $12.4k, $1.2m. Null when unknown, never "$0". */
export function fmtUsdCompact(usd: number | null): string | null {
  if (usd === null || !Number.isFinite(usd) || usd <= 0) return null
  if (usd < 0.01) return '<$0.01'
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 1 })}m`
  if (usd >= 1000) return `$${(usd / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}k`
  return `$${usd.toLocaleString('en-US', { maximumFractionDigits: usd >= 1 ? 0 : 2 })}`
}

/** A typed amount to base units of a token with `decimals`, exactly (no float). '' is 0n; anything unparseable is null. */
export function parseUnits(raw: string, decimals: number): bigint | null {
  const t = raw.trim()
  if (!t) return 0n
  const re = decimals > 0 ? new RegExp(`^\\d*(\\.\\d{0,${decimals}})?$`) : /^\d+$/
  if (!re.test(t) || t === '.') return null
  const [w, f = ''] = t.split('.')
  return BigInt(w || '0') * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0')
}

/** A typed SOL amount to lamports, exactly (no float). '' is 0n; anything unparseable is null. */
export const parseSol = (raw: string): bigint | null => parseUnits(raw, 9)

export const short = (a?: string | null, n = 4) => (!a ? '' : a.length <= n * 2 + 1 ? a : `${a.slice(0, n)}…${a.slice(-n)}`)

/** A percentage from basis points, without trailing zeros. */
export const pct = (bps: number) => {
  const n = bps / 100
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)))
}

/** `at` from the indexers: unix ms, unix seconds or an ISO string. Returns ms, or null. */
export function toMs(at: unknown): number | null {
  if (typeof at === 'number' && Number.isFinite(at) && at > 0) return at > 1e12 ? at : at * 1000
  if (typeof at === 'string' && at) {
    const n = Number(at)
    if (Number.isFinite(n) && n > 0) return n > 1e12 ? n : n * 1000
    const d = Date.parse(at)
    return Number.isFinite(d) ? d : null
  }
  return null
}

export function ago(ms: number | null, now = Date.now()): string {
  if (ms === null) return ''
  const s = Math.max(0, Math.floor((now - ms) / 1000))
  if (s < 60) return 'just now'
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h} h ago`
  const d = Math.floor(h / 24)
  return `${d} days ago`
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/* ── explorers ── */
export const txUrl = (sig: string) => `https://solscan.io/tx/${sig}`
export const accountUrl = (a: string) => `https://solscan.io/account/${a}`
export const tokenExplorerUrl = (mint: string) => `https://solscan.io/token/${mint}`
/** Where a token trades: StonkFun's own page. */
export const stonkfunUrl = (mint: string) => `https://stonkfun.xyz/token/${mint}`
