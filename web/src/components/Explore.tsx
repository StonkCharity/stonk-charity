import { useMemo, useState } from 'react'
import { useData } from '../lib/data.tsx'
import { useSite } from '../lib/site.tsx'
import { usePlatformToken } from '../lib/platformToken.ts'
import { isGraduated, type Launch } from '../lib/launches.ts'
import { LedgerSection, type Sort } from './LedgerSection.tsx'
import { PlatformCard } from './TokenCard.tsx'

const matches = (l: Launch, q: string) => {
  const n = q.trim().toLowerCase()
  if (!n) return true
  return l.name.toLowerCase().includes(n) || l.symbol.toLowerCase().includes(n) || l.mint === q.trim()
}

/**
 * Every token launched here, split by stage.
 *
 * ⛔⛔ A LAUNCH APPEARS IN EXACTLY ONE SECTION: graduated (or graduating, off the curve) OR on the
 * curve, decided by one predicate. Appearing twice would double every count on the page.
 */
export function Explore() {
  const { launches, loading, failed, solUsd } = useData()
  const site = useSite()
  const live = usePlatformToken()
  const [q, setQ] = useState('')
  const [curveSort, setCurveSort] = useState<Sort>('newest')
  const [gradSort, setGradSort] = useState<Sort>('donated')

  const own = site.token?.mint
  const found = useMemo(() => launches.filter((l) => l.mint !== own && matches(l, q)), [launches, own, q])
  const graduated = useMemo(() => found.filter(isGraduated), [found])
  const onCurve = useMemo(() => found.filter((l) => !isGraduated(l)), [found])

  const ownShown = !!site.token && (!q.trim() || site.token.name.toLowerCase().includes(q.trim().toLowerCase()) || site.token.symbol.toLowerCase().includes(q.trim().toLowerCase()) || site.token.mint === q.trim())
  const ownLead = ownShown && site.token ? <PlatformCard key="own" s={site.token} live={live} solUsd={solUsd} /> : undefined
  const ownGraduated = !!live && live.stage !== 'curve'

  return (
    <section className="page">
      <div className="wrap">
        <div className="chead">
          <p className="eyebrow" style={{ justifyContent: 'center' }}>Explore</p>
          <h1 className="chead__h">Every token launched here</h1>
          <p className="chead__sub">Every token is paired with a charity and donates a fixed share of every trade.</p>
        </div>

        <div className="cbar cbar--narrow">
          <input className="input" type="search" placeholder="Search by name, ticker or address" value={q}
            onChange={(e) => setQ(e.target.value)} aria-label="Search launches" />
        </div>

        {/* the section with tokens in it comes first: until something graduates, an empty
            "Graduated" list would sit above every live token */}
        {graduated.length === 0 && !ownGraduated ? <>
        <LedgerSection title="On the curve" blurb="Tokens still trading on their StonkFun bonding curve."
          rows={onCurve} loading={loading} failed={failed}
          sort={curveSort} onSort={setCurveSort}
          empty={q.trim() ? 'No token on the curve matches that.' : 'No token is on the curve right now.'}
          lead={!ownGraduated ? ownLead : undefined} />
        <LedgerSection title="Graduated" blurb="Tokens that completed their curve and trade on a Raydium pool."
          rows={graduated} loading={loading} failed={failed}
          sort={gradSort} onSort={setGradSort}
          empty={q.trim() ? 'No graduated token matches that.' : 'No token has graduated yet.'}
          lead={ownGraduated ? ownLead : undefined} />

        </> : <>
        <LedgerSection title="Graduated" blurb="Tokens that completed their curve and trade on a Raydium pool."
          rows={graduated} loading={loading} failed={failed}
          sort={gradSort} onSort={setGradSort}
          empty={q.trim() ? 'No graduated token matches that.' : 'No token has graduated yet.'}
          lead={ownGraduated ? ownLead : undefined} />

        <LedgerSection title="On the curve" blurb="Tokens still trading on their StonkFun bonding curve."
          rows={onCurve} loading={loading} failed={failed}
          sort={curveSort} onSort={setCurveSort}
          empty={q.trim() ? 'No token on the curve matches that.' : 'No token is on the curve right now.'}
          lead={!ownGraduated ? ownLead : undefined} />
        </>}
      </div>
    </section>
  )
}
