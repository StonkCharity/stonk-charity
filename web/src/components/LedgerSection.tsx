import { useMemo, type ReactNode } from 'react'
import { byNewest, capUsd, type Launch } from '../lib/launches.ts'
import { donatedUsd, NO_PRICES, type Prices } from '../lib/money.ts'
import { useData } from '../lib/data.tsx'
import { TokenCard } from './TokenCard.tsx'

export type Sort = 'newest' | 'donated' | 'cap'
export const SORTS: { id: Sort; label: string }[] = [
  { id: 'newest', label: 'Newest' },
  { id: 'donated', label: 'Most donated' },
  { id: 'cap', label: 'Market cap' },
]

/**
 * ⛔⛔ Launches pair with different quotes, so "most donated" and "market cap" compare in USD, never
 * in base units. An unread figure sorts last, never as 0.
 */
export function applySort(rows: Launch[], sort: Sort, prices: Prices = NO_PRICES): Launch[] {
  const c = [...rows]
  if (sort === 'donated') return c.sort((a, b) => (donatedUsd(b, prices) ?? -1) - (donatedUsd(a, prices) ?? -1) || byNewest(a, b))
  if (sort === 'cap') return c.sort((a, b) => (capUsd(b, prices) ?? -1) - (capUsd(a, prices) ?? -1) || byNewest(a, b))
  return c.sort(byNewest)
}

/** A grid of launch cards. ⛔ "could not be read" and "none yet" are different states. */
export function Ledger({ rows, loading, failed, empty, lead }: {
  rows: Launch[]; loading: boolean; failed?: boolean; empty: string; lead?: ReactNode
}) {
  if (!lead) {
    if (loading) return <div className="empty">Reading the chain</div>
    if (failed && rows.length === 0) return <div className="empty">The launch list could not be read just now. It refreshes by itself.</div>
    if (rows.length === 0) return <div className="empty">{empty}</div>
  }
  return (
    <div className="tgrid">
      {lead}
      {!loading && rows.map((l) => <TokenCard key={l.mint} l={l} />)}
    </div>
  )
}

/** A titled section with its own sort control and count. */
export function LedgerSection({ title, blurb, rows, loading, failed, empty, sort, onSort, lead }: {
  title: string; blurb: string; rows: Launch[]; loading: boolean; failed?: boolean; empty: string
  sort: Sort; onSort: (s: Sort) => void; lead?: ReactNode
}) {
  const { prices } = useData()
  const shown = useMemo(() => applySort(rows, sort, prices), [rows, sort, prices])
  return (
    <div className="sect">
      <div className="sect__head">
        <div>
          <h3 className="sect__title">
            {title}
            {!loading && !(failed && rows.length === 0) && <span className="sect__count">{rows.length + (lead ? 1 : 0)}</span>}
          </h3>
          <p className="sect__blurb">{blurb}</p>
        </div>
        <div className="chips" role="group" aria-label={`Sort ${title}`}>
          {SORTS.map((s) => (
            <button key={s.id} className="chip" aria-pressed={sort === s.id} onClick={() => onSort(s.id)}>{s.label}</button>
          ))}
        </div>
      </div>
      <Ledger rows={shown} loading={loading} failed={failed} empty={empty} lead={lead} />
    </div>
  )
}
