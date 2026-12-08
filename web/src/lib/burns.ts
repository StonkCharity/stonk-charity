import { toMs } from './format.ts'

/**
 * Buy-backs and burns made by a launch's burn leg, from `/api/burns` (the keeper's index of our
 * program's `Burned` events). ⛔⛔ `ok: false` means "we could not ask", never "there are none".
 */
export type Burn = {
  mint: string
  /** Lamports spent buying. */
  spent: bigint
  /** Tokens destroyed, base units. */
  burned: bigint
  tx: string
  slot: number
  at: number | null
}
export type BurnScan = { ok: boolean; complete: boolean; rows: Burn[] }
const FAILED: BurnScan = { ok: false, complete: false, rows: [] }

export function parseBurns(body: unknown, mint?: string): BurnScan {
  const b = body as { ok?: unknown; complete?: unknown; rows?: unknown } | null
  if (!b || b.ok !== true || !Array.isArray(b.rows)) return FAILED
  const rows: Burn[] = []
  for (const x of b.rows as Record<string, unknown>[]) {
    if (!x || typeof x.tx !== 'string' || typeof x.mint !== 'string') continue
    if (mint && x.mint !== mint) continue
    try {
      rows.push({ mint: x.mint, spent: BigInt((x.spent as string) ?? '0'), burned: BigInt(x.burned as string), tx: x.tx, slot: Number(x.slot) || 0, at: toMs(x.at) })
    } catch { /* dropped */ }
  }
  rows.sort((a, b) => b.slot - a.slot)
  return { ok: true, complete: b.complete === true, rows }
}

export async function fetchBurns(mint?: string): Promise<BurnScan> {
  try {
    const r = await fetch('/api/burns', { cache: 'no-store' })
    if (!r.ok) return FAILED
    return parseBurns(await r.json(), mint)
  } catch {
    return FAILED
  }
}

export const totalBurned = (rows: Burn[]) => rows.reduce((n, r) => n + r.burned, 0n)
export const totalSpent = (rows: Burn[]) => rows.reduce((n, r) => n + r.spent, 0n)
