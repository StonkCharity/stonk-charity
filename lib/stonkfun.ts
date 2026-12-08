/**
 * StonkFun's public API, the reads we need. Base https://stonkfun.xyz/api/public/v1 (www. 301s
 * there). Every answer is someone else's: read it, check it, never assume it.
 */
export const STONKFUN_API = 'https://stonkfun.xyz/api/public/v1'
export const SOL_MINT = 'So11111111111111111111111111111111111111112'

export type StonkPricing = {
  quote: { mint: string; symbol: string; decimals: number; tokenProgram: string }
  raise: { raw: string; units: number; minimumRaw: string }
  marketCap: { startUsd: number; graduationUsd: number; startQuote: number; graduationQuote: number; graduationMultiple: number }
  prices: { solUsd: number; quoteUsd: number; observedAt: string }
  curve: {
    programId: string
    configId: string
    curveType: string
    migrateType: string
    baseDecimals: number
    supply: string
    totalSellA: string
    totalSupplyTokens: number
    vesting?: { totalLockedAmount: string; cliffPeriod: string; unlockPeriod: string }
    cpmmCreatorFeeOn?: number
    migrateFeeRaw?: string
    derived: { virtualA: string; virtualB: string }
  }
  platform: { standard: string; reward: string }
  allowConfig: { required: { standard?: boolean }; available: { standard?: boolean | null }; standard: string }
  curveRule: { standard: string; reward: string; admits?: { standard?: boolean } }
}

export type StonkToken = {
  mint: string
  pool: string
  name: string
  symbol: string
  launchpad: string
  mode: string
  imageUrl?: string | null
  market?: { priceUsd: number; marketCapUsd: number; volume24hUsd: number; liquidityUsd: number }
  status: string
  graduationProgress?: number
  createdAt: string
}

export class StonkError extends Error {
  code: string
  status: number
  // plain fields: node's strip-types cannot strip parameter properties
  constructor(code: string, message: string, status = 0) {
    super(message)
    this.code = code
    this.status = status
  }
}

async function call<T>(path: string, f: typeof fetch = fetch): Promise<T> {
  const r = await f(`${STONKFUN_API}${path}`, { headers: { accept: 'application/json' } })
  const body = await r.json().catch(() => null)
  if (!r.ok || !body) throw new StonkError(body?.error?.code ?? 'http', body?.error?.message ?? `StonkFun answered ${r.status}`, r.status)
  return body.data as T
}

export const fetchPricing = (quoteMint = SOL_MINT, f?: typeof fetch) => call<StonkPricing>(`/launchlab/pricing?quoteMint=${encodeURIComponent(quoteMint)}`, f)
/** The "$20K start" curve (same shape as pricing; opens ~$20K, graduates ~$150K). Standard mode only. */
export const fetchThickraise = (quoteMint = SOL_MINT, f?: typeof fetch) => call<StonkPricing>(`/launchlab/thickraise?quoteMint=${encodeURIComponent(quoteMint)}`, f)

export type StonkPair = { mint: string; symbol: string; name?: string; category: string; logoUrl?: string | null; decimals?: number; launchable?: boolean; launchLabReady?: boolean }
/** Quotes a LaunchLab launch can pair against right now. */
export const fetchPairs = async (f?: typeof fetch) => (await call<{ pairs: StonkPair[] }>('/pairs?launchLabReady=true&launchable=true', f)).pairs

/** `{ token, launch }`; 404 until StonkFun has adopted the pool (about two minutes after launch). */
export async function fetchToken(mint: string, f?: typeof fetch): Promise<{ token: StonkToken; launch?: { creator?: string } } | null> {
  try {
    return await call(`/tokens/${encodeURIComponent(mint)}`, f)
  } catch (e) {
    if (e instanceof StonkError && e.status === 404) return null
    throw e
  }
}

export const fetchStats = (f?: typeof fetch) => call<{ config: Record<string, boolean | number> }>('/stats', f)
