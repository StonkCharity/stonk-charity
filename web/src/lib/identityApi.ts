/**
 * The server's identity and claim endpoints.
 * ⚠⚠ Every call sends cookies: the session is an HttpOnly cookie the page cannot read.
 */
export type Provider = 'x' | 'github'

export type Identity = {
  provider: Provider
  /** ⛔ The stable numeric id. This is what a launch writes on chain, never the handle. */
  id: string
  handle: string
  name: string
  avatar: string | null
}

export type Me = {
  users: Identity[]
  /** ⛔ Only providers a sign-in can actually be COMPLETED with. */
  providers: { name: Provider; label: string }[]
  claiming: boolean
  stub?: boolean
}

const same: RequestInit = { credentials: 'same-origin' }

/** ⚠ null means the SERVER IS UNREACHABLE, which is not "nobody is signed in". */
export async function whoAmI(): Promise<Me | null> {
  try {
    const r = await fetch('/api/me', same)
    if (!r.ok) return null
    const b = (await r.json()) as Partial<Me>
    if (!b || !Array.isArray(b.providers)) return null
    return { users: Array.isArray(b.users) ? b.users : [], providers: b.providers, claiming: b.claiming === true, stub: b.stub === true }
  } catch {
    return null
  }
}

export async function signOut(provider?: Provider): Promise<void> {
  try {
    await fetch(`/api/auth/signout${provider ? `?provider=${provider}` : ''}`, { ...same, method: 'POST' })
  } catch { /* the caller re-reads /api/me; the server is the only judge */ }
}

/** ⚠ A full page navigation, never fetch. `back` returns the visitor to where they were. */
export const signInUrl = (provider: Provider, back = typeof location !== 'undefined' ? location.pathname : '/claim') =>
  `/api/auth/start/${provider}?back=${encodeURIComponent(back)}`

export type HandleLookup = { ok: true; user: Identity | null } | { ok: false; error: string }

/** ⛔⛔ The launch form cannot skip this: the chain records the id, and a handle can change hands. */
export async function resolveHandle(provider: Provider, handle: string): Promise<HandleLookup> {
  try {
    const r = await fetch(`/api/handle?provider=${provider}&handle=${encodeURIComponent(handle)}`, same)
    const body = await r.json().catch(() => null)
    if (!r.ok) return { ok: false, error: body?.error ?? `the lookup failed (${r.status})` }
    return { ok: true, user: (body?.user ?? null) as Identity | null }
  } catch {
    return { ok: false, error: 'could not reach the server' }
  }
}

/** A numeric id back to whoever holds it now. Null on any failure: a name is a courtesy. */
export async function accountById(provider: Provider, id: string): Promise<Identity | null> {
  try {
    const r = await fetch(`/api/account?provider=${provider}&id=${encodeURIComponent(id)}`, same)
    if (!r.ok) return null
    return ((await r.json())?.user ?? null) as Identity | null
  } catch {
    return null
  }
}

export const profileUrl = (u: { provider: Provider; handle: string }) =>
  u.provider === 'x' ? `https://x.com/${u.handle}` : `https://github.com/${u.handle}`

export type Claimable = {
  mint: string
  name: string
  symbol: string
  uri: string
  leg: number
  kind: Provider
  bps: number
  handle: string
  /** ⛔ owed/paid are in this quote's base units. */
  owed: bigint
  paid: bigint
  quote: { mint: string; decimals: number }
  /** USD per whole quote unit, or null (SOL pairs: use the site's SOL price). */
  quoteUsd: number | null
}

const SOL = 'So11111111111111111111111111111111111111112'
function claimQuote(q: unknown): Claimable['quote'] {
  const x = q as { mint?: unknown; decimals?: unknown } | null | undefined
  if (!x || typeof x.mint !== 'string' || x.mint === SOL) return { mint: SOL, decimals: 9 }
  const d = Number(x.decimals)
  if (!Number.isInteger(d) || d < 0 || d > 18) throw new Error('bad decimals')
  return { mint: x.mint, decimals: d }
}

/** Everything the signed-in accounts are owed. `null` = could not ask (not "nothing owed"). */
export async function fetchClaimable(): Promise<{ rows: Claimable[]; claiming: boolean } | null> {
  try {
    const r = await fetch('/api/claimable', { ...same, cache: 'no-store' })
    if (!r.ok) return null
    const b = await r.json()
    if (!Array.isArray(b?.claimable)) return null
    const rows: Claimable[] = []
    for (const x of b.claimable) {
      try {
        rows.push({ mint: String(x.mint), name: String(x.name ?? ''), symbol: String(x.symbol ?? ''), uri: String(x.uri ?? ''), leg: Number(x.leg), kind: x.kind === 'github' ? 'github' : 'x', bps: Number(x.bps) || 0, handle: String(x.handle ?? ''), owed: BigInt(x.owed), paid: BigInt(x.paid), quote: claimQuote(x.quote), quoteUsd: typeof x.quoteUsd === 'number' && Number.isFinite(x.quoteUsd) && x.quoteUsd > 0 ? x.quoteUsd : null })
      } catch { /* dropped */ }
    }
    return { rows, claiming: b.claiming !== false }
  } catch {
    return null
  }
}

export type ClaimResult = { ok: true; tx: string; confirmed: boolean; amount: bigint } | { ok: false; error: string; tx?: string }

/** ⭐ The server sends the claim itself; the visitor only names the wallet. */
export async function claim(mint: string, leg: number, wallet: string): Promise<ClaimResult> {
  try {
    const r = await fetch('/api/claim', { ...same, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mint, leg, wallet }) })
    const b = await r.json().catch(() => null)
    if (!r.ok || !b?.tx) return { ok: false, error: b?.error ?? `the server refused (${r.status})`, ...(b?.tx ? { tx: b.tx } : {}) }
    return { ok: true, tx: String(b.tx), confirmed: b.confirmed === true, amount: BigInt(b.amount ?? '0') }
  } catch {
    return { ok: false, error: 'could not reach the server' }
  }
}
