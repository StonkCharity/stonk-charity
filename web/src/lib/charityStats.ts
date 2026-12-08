import type { Launch } from './launches.ts'

/**
 * What THIS launchpad has done for each charity, from its own launches.
 *
 * ⛔⛔ Never donate.gg's lifetime totals: none of that money came through here, and on our pages it
 * would read as our track record. These start empty and only grow from real launches.
 * ⛔⛔ Launches pair with many quotes, so amounts are summed in USD (each launch at its own quote's
 * price), never in base units. A launch that donated but whose price is unread is counted apart.
 */
export type CharityStat = { launches: number; donatedUsd: number; unpriced: number }
export type StatIndex = Record<string, CharityStat>

type Row = Pick<Launch, 'configHex'>

/** `usdOf` gives one launch's donated USD: 0 for nothing, null when it donated but is unpriced. */
export function indexByCharity<T extends Row>(rows: T[], usdOf: (r: T) => number | null): StatIndex {
  const out: StatIndex = {}
  for (const r of rows) {
    const id = r.configHex?.toLowerCase()
    if (!id) continue
    const s = (out[id] ??= { launches: 0, donatedUsd: 0, unpriced: 0 })
    s.launches += 1
    const v = usdOf(r)
    if (v === null) s.unpriced += 1
    else s.donatedUsd += v
  }
  return out
}

export const statFor = (index: StatIndex, configHex: string): CharityStat | null => index[configHex?.toLowerCase()] ?? null

export function totals(index: StatIndex) {
  let launches = 0
  let donatedUsd = 0
  let unpriced = 0
  for (const s of Object.values(index)) { launches += s.launches; donatedUsd += s.donatedUsd; unpriced += s.unpriced }
  return { launches, charities: Object.keys(index).length, donatedUsd, unpriced }
}
