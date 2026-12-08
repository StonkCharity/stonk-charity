import { useEffect, useMemo, useRef, useState } from 'react'
import { charityPage, loadCharities, loadedCharities, searchCharities, type Charity } from '../lib/charities.ts'
import { indexByCharity, statFor } from '../lib/charityStats.ts'
import { fmtUsd, plural } from '../lib/format.ts'
import { donatedUsd } from '../lib/money.ts'
import { useData } from '../lib/data.tsx'

/**
 * Choosing who gets the money. ⭐⭐ A charity is PICKED, never typed: its donate.gg config id goes on
 * chain in the launch's Terms, for good, and anybody can read it back and look it up.
 */
export function CharityPicker({ configId, onChange }: { configId: string; onChange: (configHex: string) => void }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const [all, setAll] = useState<Charity[]>(() => loadedCharities() ?? [])
  const [failed, setFailed] = useState(false)
  const { launches, prices } = useData()
  const stats = useMemo(() => indexByCharity(launches, (l) => donatedUsd(l, prices)), [launches, prices])

  useEffect(() => {
    if (all.length) return
    let live = true
    void loadCharities().then((cs) => { if (live) setAll(cs) }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [all.length])

  const results = useMemo(() => searchCharities(all, q, 40), [all, q])
  const picked = useMemo(() => all.find((c) => c.configId === configId.toLowerCase()), [all, configId])

  useEffect(() => {
    const away = (e: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [])

  const line = (c: Charity) => {
    const st = statFor(stats, c.configId)
    if (!st) return null
    return st.donatedUsd > 0 ? `${fmtUsd(st.donatedUsd)} donated here` : `${plural(st.launches, 'launch', 'launches')} here`
  }

  return (
    <div className="field">
      <label className="field__l" htmlFor="charity-search">Charity</label>
      {picked ? (
        <div className="chosen">
          <div className="chosen__top">
            <img className="chosen__logo" src={picked.logo} alt="" onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden' }} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="chosen__name">{picked.name}</div>
              <div className="chosen__meta">{picked.place}{picked.ein && ` · EIN ${picked.ein}`}</div>
              <p className="chosen__cause">{picked.mission}</p>
            </div>
            <button type="button" className="btn btn--sm" onClick={() => onChange('')}>Change</button>
          </div>
          <div className="chosen__addr">
            <span className="mono">{picked.configId.slice(0, 18)}…</span>
            <a href={charityPage(picked)} target="_blank" rel="noreferrer noopener">View on Donate.gg</a>
          </div>
        </div>
      ) : (
        <div ref={boxRef} style={{ position: 'relative' }}>
          <input id="charity-search" className="input" placeholder="Search charities" value={q} autoComplete="off"
            onChange={(e) => { setQ(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} />
          {open && (
            <div className="pick">
              {results.map((c) => (
                <button key={c.configId} type="button" className="pick__row" onClick={() => { onChange(c.configId); setQ(''); setOpen(false) }}>
                  <img className="pick__logo" src={c.logo} alt="" onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden' }} />
                  <span style={{ minWidth: 0 }}>
                    <span className="pick__name">{c.name}{line(c) && <span className="pick__assets">{line(c)}</span>}</span>
                    <span className="pick__cause">{c.mission}</span>
                  </span>
                </button>
              ))}
              {results.length === 0 && (
                <div className="pick__none">{failed ? 'The directory could not be loaded. Reload to try again.' : all.length === 0 ? 'Loading charities' : 'Nothing matches that.'}</div>
              )}
              <div className="pick__foot">
                {all.length.toLocaleString('en-US')} charities, paid through Donate.gg&rsquo;s public donation relay. Being listed is not an endorsement.
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
