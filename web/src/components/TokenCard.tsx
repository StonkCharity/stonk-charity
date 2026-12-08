import { useEffect, useState } from 'react'
import { capUsd, isGraduated, type Launch } from '../lib/launches.ts'
import { charityByConfig, loadCharities } from '../lib/charities.ts'
import { fmtUsd, fmtUsdCompact } from '../lib/format.ts'
import { donatedUsd, fmtAmount, launchAsset } from '../lib/money.ts'
import { useData } from '../lib/data.tsx'
import { tokenHref } from '../lib/router.ts'
import type { SiteToken } from '../lib/siteState.ts'
import type { PlatformView } from '../lib/platform.ts'
import { Link } from './Link.tsx'
import { TokenImage } from './TokenImage.tsx'

/** ⚠ One shared directory load for every card (`loadCharities` dedupes). */
export function useCharityName(configId: string): string | null {
  const [name, setName] = useState<string | null>(null)
  useEffect(() => {
    if (!configId) return
    let live = true
    void loadCharities().then((cs) => { if (live) setName(charityByConfig(cs, configId)?.name ?? null) }).catch(() => {})
    return () => { live = false }
  }, [configId])
  return name
}

/**
 * One launch, as a card: art, ticker, name, market cap, and ⭐ the charity it pays, named. A card here
 * that hid the charity would be a StonkFun card.
 */
export function TokenCard({ l }: { l: Launch }) {
  const charity = useCharityName(l.configId)
  const { prices, pairs } = useData()
  const gaveUsd = donatedUsd(l, prices)
  /* ⛔ In USD across quotes; with the price unread, the amount in the launch's own quote instead. */
  const gave = l.donated === 0n && l.donatedSol === 0n ? ''
    : gaveUsd !== null ? `${fmtUsd(gaveUsd)} donated`
    : l.donated > 0n ? `${fmtAmount(l.donated, launchAsset(l, pairs), 3)} donated`
    : `${fmtAmount(l.donatedSol, { symbol: 'SOL', decimals: 9 }, 3)} donated`
  return (
    <Link className="tcard" to={tokenHref(l.mint)}>
      <div className="tcard__art">
        <TokenImage uri={l.uri} symbol={l.symbol} className="tcard__img" />
        {isGraduated(l) && <span className="tcard__badge">{l.stage === 'graduated' ? 'Graduated' : 'Graduating'}</span>}
      </div>
      <div className="tcard__body">
        {/* the pair, at a glance (launches trade against many different tokens) */}
        <div className="tcard__top"><span className="tcard__sym mono">${l.symbol}</span><span className="tcard__pair">{launchAsset(l, pairs).symbol}</span></div>
        <div className="tcard__name">{l.name}</div>
        <div className="tcard__cap">
          {fmtUsdCompact(capUsd(l, prices)) ?? <span className="tcard__dash">–</span>}
          <span className="tcard__capk">Market cap</span>
        </div>
        {/* ⚠ Always rendered so every card is the same height; empty until something was donated. */}
        <span className="tcard__gave">{gave}</span>
        <div className="tcard__pays">
          <span className="tcard__paysk">Charity · {l.charityBps / 100}%</span>
          <span className="tcard__paysv">{charity ?? 'A Donate.gg charity'}</span>
        </div>
      </div>
    </Link>
  )
}

/**
 * Stonk Charity's own token, in the same card. ⛔ No charity line: it is not a charity launch, and a
 * card implying a split the chain does not enforce would be a false claim.
 */
export function PlatformCard({ s, live, solUsd }: { s: SiteToken; live: PlatformView | null | undefined; solUsd: number | null }) {
  const { pairs: pairList } = useData()
  const ownPairSymbol = (m: string) => (!m || m === 'So11111111111111111111111111111111111111112' ? 'SOL' : pairList?.find((p) => p.mint === m)?.symbol ?? '')
  const cap = live ? (live.capUsd ?? (live.marketCapSol !== null && solUsd !== null ? live.marketCapSol * solUsd : null)) : null
  return (
    <Link className="tcard tcard--own" to={tokenHref(s.mint)}>
      <div className="tcard__art">
        <TokenImage src={s.image || undefined} symbol={s.symbol} className="tcard__img" />
        {live && live.stage !== 'curve' && <span className="tcard__badge">{live.stage === 'graduated' ? 'Graduated' : 'Graduating'}</span>}
      </div>
      <div className="tcard__body">
        <div className="tcard__top"><span className="tcard__sym mono">${s.symbol}</span><span className="tcard__pair">{ownPairSymbol(s.quoteMint)}</span></div>
        <div className="tcard__name">{s.name}</div>
        <div className="tcard__cap">
          {fmtUsdCompact(cap) ?? <span className="tcard__dash">–</span>}
          <span className="tcard__capk">Market cap</span>
        </div>
        <span className="tcard__gave" />
        <div className="tcard__pays">
          <span className="tcard__paysk">Stonk Charity</span>
          <span className="tcard__paysv">The launchpad&rsquo;s own token</span>
        </div>
      </div>
    </Link>
  )
}
