/**
 * Donations and burns, indexed from OUR program's own events (Donated / Burned). Every figure
 * is the chain's: the event carries the mint, the charity's config id and the lamports.
 *
 * ⭐ Incremental: only signatures newer than the cursor are fetched (pump.family's watcher once
 * re-read its whole history every 15 s and saturated the RPC key). The cursor moves only after a
 * walk completed without a gap; a failed fetch leaves it and the file says `complete: false`.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { Connection } from '@solana/web3.js'
import { PROGRAM_ID, parseEvents } from '../../lib/charity.ts'

/** `asset`: what reached donate.gg (WSOL = SOL, native or converted; else the quote token). `lamports` = amount in that asset's base units. */
export type DonationRow = { mint: string; configId: string; asset: string; lamports: string; tx: string; slot: number; at: number | null }
export type BurnRow = { mint: string; spent: string; burned: string; tx: string; slot: number; at: number | null }
type State = { cursor: string | null; donations: DonationRow[]; burns: BurnRow[] }

const read = (f: string): State => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    return { cursor: null, donations: [], burns: [] }
  }
}
const writeAtomic = (f: string, doc: unknown) => {
  writeFileSync(`${f}.tmp`, JSON.stringify(doc))
  renameSync(`${f}.tmp`, f)
}

export async function indexOnce(conn: Connection, files: { state: string; donations: string; burns: string }, maxPages = 20) {
  const st = read(files.state)
  const fresh: { signature: string; slot: number; blockTime?: number | null; err: unknown }[] = []
  let before: string | undefined
  let complete = false
  for (let page = 0; page < maxPages; page++) {
    const sigs = await conn.getSignaturesForAddress(PROGRAM_ID, { before, until: st.cursor ?? undefined, limit: 1000 }, 'confirmed')
    fresh.push(...sigs)
    if (sigs.length < 1000) {
      complete = true
      break
    }
    before = sigs[sigs.length - 1].signature
  }
  if (!complete) {
    // ⛔ a hole between the cursor and the oldest page fetched: record nothing, move nothing
    const at = new Date().toISOString()
    writeAtomic(files.donations, { complete: false, at, rows: [...st.donations].reverse() })
    writeAtomic(files.burns, { complete: false, at, rows: [...st.burns].reverse() })
    return { fetched: fresh.length, donations: st.donations.length, burns: st.burns.length, complete: false }
  }
  let gap = false
  // oldest first, so the cursor can stop at the first failure
  const ordered = fresh.filter((s) => !s.err).reverse()
  let newCursor = st.cursor
  for (const s of ordered) {
    const t = await conn.getTransaction(s.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 1 }).catch(() => undefined)
    if (t === undefined || t === null) {
      gap = true
      break
    }
    for (const e of parseEvents(t.meta?.logMessages ?? [])) {
      if (e.name === 'Donated') st.donations.push({ mint: e.mint.toBase58(), configId: e.configId.toBase58(), asset: e.asset.toBase58(), lamports: e.amount.toString(), tx: s.signature, slot: s.slot, at: s.blockTime ?? null })
      if (e.name === 'Burned') st.burns.push({ mint: e.mint.toBase58(), spent: e.spent.toString(), burned: e.burned.toString(), tx: s.signature, slot: s.slot, at: s.blockTime ?? null })
    }
    newCursor = s.signature
  }
  // failed txs carry no events; the newest one may still advance the cursor when nothing is pending
  if (!gap && fresh.length) newCursor = fresh[0].signature
  st.cursor = newCursor
  const dedupe = <T extends { tx: string }>(xs: T[]) => [...new Map(xs.map((x) => [x.tx + JSON.stringify(x), x])).values()]
  st.donations = dedupe(st.donations)
  st.burns = dedupe(st.burns)
  writeAtomic(files.state, st)
  const at = new Date().toISOString()
  writeAtomic(files.donations, { complete: !gap, at, rows: [...st.donations].reverse() })
  writeAtomic(files.burns, { complete: !gap, at, rows: [...st.burns].reverse() })
  return { fetched: fresh.length, donations: st.donations.length, burns: st.burns.length, complete: !gap }
}
