import { useEffect, useMemo, useState } from 'react'
import { charityPage, loadCharities, loadedCharities, searchCharities, type Charity } from '../lib/charities.ts'
import { indexByCharity, statFor, type StatIndex } from '../lib/charityStats.ts'
import { fmtUsd, plural } from '../lib/format.ts'
import { donatedUsd } from '../lib/money.ts'
import { useData } from '../lib/data.tsx'
import { LAUNCH } from '../lib/router.ts'
import { Link } from './Link.tsx'

/** What launches HERE did for one charity, or nothing. ⛔ Never a zero, never donate.gg's figures. */
function statLine(stats: StatIndex, c: Charity) {
  const st = statFor(stats, c.configId)
  if (!st) return null
  return st.donatedUsd > 0 ? `${plural(st.launches, 'launch', 'launches')} · ${fmtUsd(st.donatedUsd)} donated` : plural(st.launches, 'launch', 'launches')
}

type Sort = 'used' | 'name'
const SORTS: { id: Sort; label: string }[] = [{ id: 'used', label: 'Most used' }, { id: 'name', label: 'A to Z' }]
const PAGE = 24

export function Charities() {
  const [all, setAll] = useState<Charity[]>(() => loadedCharities() ?? [])
  const [failed, setFailed] = useState(false)
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<Sort>('used')
  const [shown, setShown] = useState(PAGE)
  const { launches, prices } = useData()
  const stats = useMemo(() => indexByCharity(launches, (l) => donatedUsd(l, prices)), [launches, prices])

  useEffect(() => {
    if (all.length) return
    let live = true
    void loadCharities().then((cs) => { if (live) setAll(cs) }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [all.length])

  useEffect(() => { setShown(PAGE) }, [q, sort])

  const rows = useMemo(() => {
    if (q.trim()) return searchCharities(all, q, 400)
    const c = [...all]
    if (sort === 'name') return c.sort((a, b) => a.name.localeCompare(b.name, 'en'))
    /* ⛔ The tiebreak (donate.gg's own figure) decides ORDER only; it is never rendered. */
    return c.sort((a, b) => {
      const sa = statFor(stats, a.configId), sb = statFor(stats, b.configId)
      const da = sa?.donatedUsd ?? 0, db = sb?.donatedUsd ?? 0
      if (db !== da) return db - da
      return (sb?.launches ?? 0) - (sa?.launches ?? 0) || b.raisedUsd - a.raisedUsd
    })
  }, [all, q, sort, stats])

  return (
    <section className="page">
      <div className="wrap">
        <div className="chead">
          <p className="eyebrow" style={{ justifyContent: 'center' }}>Charities</p>
          <h1 className="chead__h">Find a cause worth launching for</h1>
          <p className="chead__sub">{all.length === 0 ? 'Loading the directory' : <><b>{all.length.toLocaleString('en-US')}</b> charities to choose from.</>}</p>
        </div>

        <div className="cbar">
          <input className="input" type="search" placeholder="Search charities" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search charities" />
          <div className="chips">
            {SORTS.map((s) => (
              <button key={s.id} className="chip" aria-pressed={!q.trim() && sort === s.id} disabled={!!q.trim()} onClick={() => setSort(s.id)}>{s.label}</button>
            ))}
          </div>
        </div>

        {failed ? (
          <div className="empty">The directory could not be loaded. Reload the page to try again.</div>
        ) : all.length === 0 ? (
          <div className="empty">Loading charities</div>
        ) : rows.length === 0 ? (
          <div className="empty">Nothing matches &ldquo;{q.trim()}&rdquo;.</div>
        ) : (
          <>
            <div className="cgrid">
              {rows.slice(0, shown).map((c) => (
                <article key={c.configId} className="ccard">
                  <div className="ccard__top">
                    <img className="ccard__logo" src={c.logo} alt="" loading="lazy" decoding="async"
                      onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden' }} />
                  </div>
                  <h3 className="ccard__name">{c.name}</h3>
                  {c.place && <div className="ccard__place">{c.place}</div>}
                  <p className="ccard__mission">{c.mission}</p>
                  <div className="ccard__foot">
                    <span>{statLine(stats, c)}</span>
                    <a href={charityPage(c)} target="_blank" rel="noreferrer noopener">Details</a>
                  </div>
                  <Link className="btn btn--sm ccard__cta" to={`${LAUNCH}?charity=${c.configId}`}>Launch for them</Link>
                </article>
              ))}
            </div>
            {shown < rows.length && (
              <div style={{ marginTop: 30, textAlign: 'center' }}>
                <button className="btn" onClick={() => setShown(shown + PAGE * 2)}>Show more ({(rows.length - shown).toLocaleString('en-US')} left)</button>
              </div>
            )}
          </>
        )}
        <p className="cnote">Charities are listed from Donate.gg&rsquo;s public directory and paid through its donation relay. Being listed is not an endorsement.</p>
      </div>
    </section>
  )
}
