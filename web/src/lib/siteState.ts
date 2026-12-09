/**
 * What the box says about the site as a whole: is launching open, and which token is our own.
 *
 * ⭐ THE GATE OPENS BY ITSELF. Stonk Charity's own token is launched by the operator; the keeper's
 * watcher recognises it and `/api/site` starts answering with it. This polls that, so an open tab
 * unlocks the launch form within seconds, with no deploy and no reload.
 *
 * ⛔ CLOSED UNTIL TOLD OTHERWISE. A failed or unanswered read never opens launching.
 */
export type SiteToken = {
  mint: string
  creator: string
  name: string
  symbol: string
  image: string
  /** The pool the watcher saw created, and its quote mint (any pair). */
  pool: string
  quoteMint: string
  tx: string
  slot: number | null
  at: string | number | null
}
export type SiteState = {
  launchOpen: boolean
  /** Launching closed for good (the site was wound down). */
  closed: boolean
  token: SiteToken | null
  known: boolean
  /** The launch transaction's address lookup table, or '' for none. */
  lut: string
  /** Our own token's ticker, for the gate copy. */
  mainSymbol: string
}

export const CLOSED: SiteState = { launchOpen: false, closed: false, token: null, known: false, lut: '', mainSymbol: 'CHARITY' }
/** While closed somebody is waiting on it (every 3 s); once open it only needs to notice a change eventually. */
export const POLL_CLOSED_MS = 3000
export const POLL_OPEN_MS = 60_000

export const isBase58Key = (s: unknown): s is string => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)

export function parseSite(raw: unknown): SiteState | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as { launchOpen?: unknown; closed?: unknown; token?: Record<string, unknown> | null; config?: Record<string, unknown> }
  if (typeof r.launchOpen !== 'boolean') return null
  const t = r.token
  const cfg = r.config ?? {}
  return {
    launchOpen: r.launchOpen && r.closed !== true,
    closed: r.closed === true,
    known: true,
    lut: isBase58Key(cfg.lut) ? cfg.lut : '',
    mainSymbol: typeof cfg.mainSymbol === 'string' && /^[A-Za-z0-9]{1,10}$/.test(cfg.mainSymbol) ? cfg.mainSymbol : 'CHARITY',
    token:
      t && isBase58Key(t.mint)
        ? {
            mint: t.mint as string,
            creator: String(t.creator ?? ''),
            name: String(t.name ?? ''),
            symbol: String(t.symbol ?? ''),
            // ⭐ Our own copy of the token's image; until it is copied, the logo bundled with the site.
            image: typeof t.image === 'string' && t.image ? t.image : '/charity-token.png',
            pool: isBase58Key(t.pool) ? (t.pool as string) : '',
            quoteMint: isBase58Key(t.quoteMint) ? (t.quoteMint as string) : '',
            tx: String(t.tx ?? ''),
            slot: typeof t.slot === 'number' ? t.slot : null,
            at: (t.at as string | number | null) ?? null,
          }
        : null,
  }
}

export async function fetchSite(): Promise<SiteState | null> {
  try {
    const r = await fetch('/api/site', { cache: 'no-store' })
    if (!r.ok) return null
    // ⚠ A deployment with no API answers this path with index.html and a 200: parse, never trust the status.
    return parseSite(await r.json())
  } catch {
    return null
  }
}

export const isPlatformToken = (s: SiteState, mint: string) => !!s.token && s.token.mint === mint
