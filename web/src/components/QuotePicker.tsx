import { useEffect, useMemo, useRef, useState } from 'react'
import { groupPairs, routeLine, SOL_PAIR, type Pair } from '../lib/pairs.ts'

/** A pair's logo, or its first letter in a plain disc when there is none (or it fails to load). */
export function PairLogo({ pair, className = 'plogo' }: { pair: Pick<Pair, 'logo' | 'symbol'>; className?: string }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => { setFailed(false) }, [pair.logo])
  if (!pair.logo || failed) return <span className={`${className} plogo--none`} aria-hidden="true">{pair.symbol.slice(0, 1)}</span>
  return <img className={className} src={pair.logo} alt="" decoding="async" onError={() => setFailed(true)} />
}

/** Rows rendered per category before a search is needed (Custom alone has hundreds). */
const PER_GROUP = 40

/**
 * What the launch is paired with: any quote StonkFun lists for LaunchLab, grouped as on its own
 * launch page, searchable by symbol, name or mint. Each row says how the charity's share of that pair
 * is donated, in one plain line.
 */
export function QuotePicker({ pairs, value, onChange, disabled }: { pairs: Pair[] | null; value: Pair; onChange: (p: Pair) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const boxRef = useRef<HTMLDivElement>(null)
  const list = pairs ?? [SOL_PAIR]
  const groups = useMemo(() => groupPairs(list, q), [list, q])

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc) }
  }, [open])

  const pick = (p: Pair) => { onChange(p); setOpen(false); setQ('') }

  return (
    <div className="field">
      <span className="field__l" id="quote-label">Paired with</span>
      <div ref={boxRef} style={{ position: 'relative' }}>
        <button type="button" className="qpick" aria-labelledby="quote-label" aria-expanded={open} disabled={disabled}
          onClick={() => setOpen((o) => !o)}>
          <PairLogo pair={value} />
          <span className="qpick__text">
            <span className="qpick__sym">{value.symbol}</span>
            <span className="qpick__name">{value.name}</span>
          </span>
          <span className="qpick__act">{open ? 'Close' : 'Change'}</span>
        </button>
        {open && (
          <div className="pick pick--quotes">
            <div className="pick__search">
              <input className="input" type="search" placeholder="Search by symbol, name or address" value={q} autoFocus autoComplete="off"
                spellCheck={false} onChange={(e) => setQ(e.target.value)} aria-label="Search pairs" />
            </div>
            {groups.map((g) => (
              <div key={g.key} role="group" aria-label={g.label}>
                <div className="pick__group"><span>{g.label}</span><span>{g.pairs.length.toLocaleString('en-US')}</span></div>
                {g.pairs.slice(0, PER_GROUP).map((p) => (
                  <button key={p.mint} type="button" className={`pick__row${p.mint === value.mint ? ' is-on' : ''}`} onClick={() => pick(p)}
                    aria-current={p.mint === value.mint ? 'true' : undefined}>
                    <PairLogo pair={p} className="pick__logo plogo" />
                    <span style={{ minWidth: 0 }}>
                      <span className="pick__name">{p.symbol}{p.name && p.name !== p.symbol && <span className="pick__nm">{p.name}</span>}</span>
                      <span className="pick__cause">{routeLine(p.route, p.symbol)}</span>
                    </span>
                  </button>
                ))}
                {g.pairs.length > PER_GROUP && (
                  <div className="pick__more">Search to find the other {(g.pairs.length - PER_GROUP).toLocaleString('en-US')}</div>
                )}
              </div>
            ))}
            {groups.length === 0 && <div className="pick__none">Nothing matches that.</div>}
            {pairs === null && <div className="pick__none">The full pair list is loading. SOL is always available.</div>}
          </div>
        )}
      </div>
      {/* only once the pair's route is known: no half-empty sentence while it loads */}
      {routeLine(value.route, value.symbol) ? <p className="field__h">The charity&rsquo;s share on this pair: <strong>{routeLine(value.route, value.symbol)}</strong>.</p> : null}
    </div>
  )
}
