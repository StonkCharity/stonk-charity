import { toConfigHex } from './configId.ts'
import { toMs } from './format.ts'
import { SOL_MINT } from './pairs.ts'

/**
 * Every donation this launchpad has made, from `/api/donations`: the keeper's index of our program's
 * `Donated` events (amount, charity and launch all come from the event, on chain).
 *
 * ⛔⛔ `ok: false` means "we could not ask", NEVER "there are none". ⛔ `complete: false` means the
 * index has a hole: rows are real, their SUM is a lower bound and is not printed as a total.
 */
export type Donation = {
  mint: string
  configId: string
  configHex: string
  /** What reached donate.gg: WSOL = SOL (native or converted), else the launch's quote mint. */
  asset: string
  /** ⛔ The amount in `asset`'s base units (lamports only when the asset is SOL). */
  lamports: bigint
  tx: string
  slot: number
  at: number | null
}
export type DonationScan = { ok: boolean; complete: boolean; rows: Donation[] }
export const FAILED: DonationScan = { ok: false, complete: false, rows: [] }

export function parseDonations(body: unknown): DonationScan {
  const b = body as { ok?: unknown; complete?: unknown; rows?: unknown } | null
  if (!b || b.ok !== true || !Array.isArray(b.rows)) return FAILED
  const rows: Donation[] = []
  for (const x of b.rows as Record<string, unknown>[]) {
    if (!x || typeof x.tx !== 'string' || typeof x.mint !== 'string') continue
    /* ⚠ One unparseable row is dropped; it does not take the whole register down. */
    try {
      const configId = String(x.configId ?? '')
      rows.push({
        mint: x.mint,
        configId,
        configHex: toConfigHex(configId) ?? '',
        asset: typeof x.asset === 'string' && x.asset ? x.asset : SOL_MINT,
        lamports: BigInt(x.lamports as string),
        tx: x.tx,
        slot: Number(x.slot) || 0,
        at: toMs(x.at),
      })
    } catch { /* dropped */ }
  }
  rows.sort((a, b) => b.slot - a.slot)
  return { ok: true, complete: b.complete === true, rows }
}

export async function fetchDonations(): Promise<DonationScan> {
  try {
    const r = await fetch('/api/donations', { cache: 'no-store' })
    if (!r.ok) return FAILED
    return parseDonations(await r.json())
  } catch {
    return FAILED
  }
}

/** ⛔ One asset only: summing rows of different assets adds different tokens' base units. */
export const totalLamports = (rows: Donation[], asset = SOL_MINT) => rows.reduce((n, r) => (r.asset === asset ? n + r.lamports : n), 0n)
export const donationsForMint = (rows: Donation[], mint: string) => rows.filter((r) => r.mint === mint)
export const donationsForCharity = (rows: Donation[], configId: string) => {
  const hex = toConfigHex(configId)
  return hex ? rows.filter((r) => r.configHex === hex) : []
}
