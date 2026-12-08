import { toConfigHex } from './configId.ts'

/**
 * The charities a launch can pay: donate.gg's public directory, 2,705 organisations, each with the
 * 32-byte config id donate.gg's relay routes by. ⛔ Every id was read from donate.gg's own API; the
 * relay does not validate ids, so none is ever typed by hand.
 *
 * ⛔⛔ `raisedUsd` and `donations` are donate.gg's own lifetime figures and are NEVER rendered. They
 * only break ties when ordering the directory. What the site prints is what launches HERE did.
 *
 * ⛔ Fetched, not bundled: a megabyte of JSON. One in-flight request is shared.
 */
export type Charity = {
  name: string
  slug: string
  /** Lowercase hex, `0x` + 64. */
  configId: string
  ein: string
  logo: string
  place: string
  mission: string
  raisedUsd: number
  donations: number
}

type Row = { n: string; s: string; c: string; e: string; l: string; p: string; m: string; r: number; d: number }

let cache: Charity[] | null = null
let inflight: Promise<Charity[]> | null = null

export const loadedCharities = (): Charity[] | null => cache

export function parseCharities(rows: Row[]): Charity[] {
  return rows
    .filter((x) => x && typeof x.n === 'string' && /^0x[0-9a-fA-F]{64}$/.test(x.c))
    .map((x) => ({
      name: x.n, slug: x.s, configId: x.c.toLowerCase(), ein: x.e ?? '',
      logo: x.l ?? '', place: x.p ?? '', mission: x.m ?? '',
      raisedUsd: Number(x.r) || 0, donations: Number(x.d) || 0,
    }))
}

export async function loadCharities(): Promise<Charity[]> {
  if (cache) return cache
  if (inflight) return inflight
  inflight = fetch('/charities.json')
    .then((r) => {
      if (!r.ok) throw new Error(`charities.json ${r.status}`)
      return r.json() as Promise<Row[]>
    })
    .then((rows) => (cache = parseCharities(rows)))
    .finally(() => { inflight = null })
  return inflight
}

export const charityPage = (c: Charity) => `https://www.donate.gg/charities/${c.slug}`

/** ⚠ Ranked: a name that starts with the query outranks one containing it, both outrank the mission. */
/**
 * Lower case, punctuation and apostrophes dropped, spaces collapsed: "st jude" must find
 * "St. Jude Children's Research Hospital" (found in the browser 8 Dec: the period hid it).
 */
export const normalise = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/['’`.]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

export function searchCharities(all: Charity[], q: string, limit = 40): Charity[] {
  const n = normalise(q)
  if (!n) return all.slice(0, limit)
  const words = n.split(' ')
  const scored: { c: Charity; s: number }[] = []
  // ⛔ No early break: on a common word the best-known charities may come late in the list.
  for (const c of all) {
    const name = normalise(c.name)
    let s = -1
    if (name === n) s = 0
    else if (name.startsWith(n)) s = 1
    else if (name.includes(n)) s = 2
    else if (words.every((w) => name.includes(w))) s = 2.5
    else if (normalise(c.place).includes(n)) s = 3
    else if (normalise(c.mission).includes(n)) s = 4
    if (s >= 0) scored.push({ c, s })
  }
  scored.sort((a, b) => a.s - b.s || b.c.raisedUsd - a.c.raisedUsd)
  return scored.slice(0, limit).map((x) => x.c)
}

/** By config id, hex OR base58 (the API's form). */
export function charityByConfig(all: Charity[], id: string): Charity | undefined {
  const hex = toConfigHex(id)
  return hex ? all.find((c) => c.configId === hex) : undefined
}
