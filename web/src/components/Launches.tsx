import { useMemo } from 'react'
import { EXPLORE } from '../lib/router.ts'
import { useData } from '../lib/data.tsx'
import { useSite } from '../lib/site.tsx'
import { usePlatformToken } from '../lib/platformToken.ts'
import { Link } from './Link.tsx'
import { Ledger, applySort } from './LedgerSection.tsx'
import { PlatformCard } from './TokenCard.tsx'

const HOME_ROWS = 6

/** Recent launches, newest first. ⭐ No sort control: this panel answers "what just happened". */
export function Launches() {
  const { launches, loading, failed, solUsd } = useData()
  const site = useSite()
  const live = usePlatformToken()
  const own = site.token?.mint
  const rows = useMemo(() => applySort(launches.filter((l) => l.mint !== own), 'newest').slice(0, HOME_ROWS), [launches, own])
  const total = launches.filter((l) => l.mint !== own).length

  return (
    <section id="explore-preview">
      <div className="wrap">
        <div className="head head--center" style={{ marginBottom: 22 }}>
          <p className="eyebrow">Explore</p>
          <h2>Recent launches</h2>
        </div>
        <Ledger rows={rows} loading={loading} failed={failed} empty="Nothing here yet. Launch the first one."
          lead={site.token ? <PlatformCard key="own" s={site.token} live={live} solUsd={solUsd} /> : undefined} />
        {total > HOME_ROWS && (
          <div style={{ marginTop: 26, textAlign: 'center' }}>
            <Link className="btn" to={EXPLORE}>See all {total.toLocaleString('en-US')} launches</Link>
          </div>
        )}
      </div>
    </section>
  )
}
