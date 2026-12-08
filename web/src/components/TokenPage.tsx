import { useEffect, useState, type ReactNode } from 'react'
import { useData } from '../lib/data.tsx'
import { useSite, isPlatformToken } from '../lib/site.tsx'
import { usePlatformToken } from '../lib/platformToken.ts'
import { capUsd, type Launch, type LegView } from '../lib/launches.ts'
import { donatedUsd, fmtAmount, launchAsset, SOL_ASSET } from '../lib/money.ts'
import { pairByMint, routeLine } from '../lib/pairs.ts'
import { charityByConfig, charityPage, loadCharities, type Charity } from '../lib/charities.ts'
import {
  DASH, accountUrl, fmtUnits, fmtUsd, fmtUsdCompact, pct, short, stonkfunUrl, tokenExplorerUrl, txUrl,
} from '../lib/format.ts'
import { EXPLORE } from '../lib/router.ts'
import { AccountShare } from './AccountShare.tsx'
import { TokenDonations } from './Donations.tsx'
import { TokenBurns } from './Burns.tsx'
import { TokenImage } from './TokenImage.tsx'
import { PayNow } from './PayNow.tsx'
import { PairLogo } from './QuotePicker.tsx'
import { Link } from './Link.tsx'

/**
 * A token's page. Two kinds have one: a charity launch (in /api/launches) and Stonk Charity's own
 * token (named by /api/site). ⛔ Every figure is from a read; an unread one is a dash, never 0.
 */
export function TokenPage({ mint }: { mint: string }) {
  const site = useSite()
  const { launches, loading, failed } = useData()
  const l = launches.find((x) => x.mint === mint)
  if (l) return <CharityTokenPage l={l} own={isPlatformToken(site, mint)} />
  if (isPlatformToken(site, mint)) return <PlatformTokenPage />
  if (loading || !site.known) return <section><div className="wrap"><div className="empty">Reading the chain</div></div></section>
  if (failed && launches.length === 0) {
    return <section><div className="wrap"><div className="empty">The launch list could not be read just now. This page refreshes by itself.</div></div></section>
  }
  return (
    <section>
      <div className="wrap">
        <div className="head head--center">
          <p className="eyebrow">Not found</p>
          <h2>No charity launch at this address</h2>
          <p>This page shows tokens launched through Stonk Charity, because only those have a charity and a split recorded on chain. A launch appears here within a minute of landing.</p>
        </div>
        <div style={{ textAlign: 'center' }}><Link className="btn" to={EXPLORE}>Back to explore</Link></div>
      </div>
    </section>
  )
}

function Row({ k, v }: { k: ReactNode; v: ReactNode }) {
  return <div className="trow"><span className="trow__k">{k}</span><span className="trow__v">{v}</span></div>
}

const ext = (href: string, label: ReactNode, mono = false) => (
  <a className={mono ? 'mono' : undefined} href={href} target="_blank" rel="noreferrer noopener">{label}</a>
)

function stageTag(stage: Launch['stage'], progress: number | null) {
  if (stage === 'graduated') return 'Graduated'
  if (stage === 'migrating') return 'Graduating'
  return progress === null ? 'On the curve' : `On the curve · ${Math.floor(progress * 100)}% to graduation`
}

function PlatformTokenPage() {
  const site = useSite()
  const { solUsd } = useData()
  const live = usePlatformToken()
  const s = site.token!
  const cap = live ? (live.capUsd ?? (live.marketCapSol !== null && solUsd !== null ? live.marketCapSol * solUsd : null)) : null
  return (
    <>
      <section className="tok">
        <div className="wrap">
          <Link className="tok__back" to={EXPLORE}>Back to explore</Link>
          <div className="tok__head">
            <TokenImage src={s.image || undefined} symbol={s.symbol} className="tok__art" />
            <div style={{ minWidth: 0 }}>
              <div className="tok__sym mono">${s.symbol}</div>
              <h1 className="tok__name">{s.name}</h1>
            </div>
            <div className="tok__badges">
              <span className="tag tag--live">Stonk Charity · The launchpad&rsquo;s own token</span>
              {live && <span className="tag">{stageTag(live.stage, live.progress)}</span>}
            </div>
          </div>
          <div className="figs figs--3">
            <div className="fig"><div className="fig__k">Market cap</div><div className="fig__v">{fmtUsdCompact(cap) ?? DASH}</div></div>
            <div className="fig"><div className="fig__k">Supply</div><div className="fig__v">{live ? fmtUnits(live.supply, live.decimals, 0) : DASH}</div></div>
            <div className="fig"><div className="fig__k">Paired with</div><div className="fig__v">SOL</div></div>
          </div>
        </div>
      </section>
      <section className="section--alt">
        <div className="wrap">
          <div className="tok__cols">
            <div>
              <p className="eyebrow" style={{ justifyContent: 'center' }}>Token details</p>
              <div className="ledger">
                <Row k="Token" v={ext(tokenExplorerUrl(s.mint), short(s.mint, 6), true)} />
                {s.creator && <Row k="Launched by" v={ext(accountUrl(s.creator), short(s.creator, 6), true)} />}
                {s.tx && <Row k="Launch transaction" v={ext(txUrl(s.tx), 'View on Solscan')} />}
              </div>
            </div>
            <div>
              <p className="eyebrow" style={{ justifyContent: 'center' }}>Trade</p>
              <div className="ledger">
                <Row k="Contract address" v={<span className="mono breakall">{s.mint}</span>} />
                <Row k="Market" v={ext(stonkfunUrl(s.mint), 'Trade on StonkFun')} />
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  )
}

function legLabel(leg: LegView): ReactNode {
  if (leg.kind === 'burn') return 'Bought back and burned'
  if (leg.kind === 'wallet') return <>To {ext(accountUrl(leg.wallet ?? ''), short(leg.wallet, 4), true)}</>
  return <AccountShare kind={leg.kind} id={leg.id ?? '0'} />
}

function CharityTokenPage({ l, own }: { l: Launch; own: boolean }) {
  const { prices, pairs, donations } = useData()
  const [charity, setCharity] = useState<Charity | null>(null)
  useEffect(() => {
    let live = true
    void loadCharities().then((cs) => { if (live) setCharity(charityByConfig(cs, l.configId) ?? null) }).catch(() => {})
    return () => { live = false }
  }, [l.configId])

  const restPct = (10000 - l.charityBps) / 100
  const ofAll = (bps: number) => pct(bps)
  const hasBurn = l.legs.some((x) => x.kind === 'burn')
  /* ⛔ Every amount on this page is in THIS launch's quote (its decimals, its symbol). */
  const asset = launchAsset(l, pairs)
  const pair = pairByMint(pairs, l.quote.mint)
  const amt = (v: bigint, f = 4) => fmtAmount(v, asset, f)
  const gaveUsd = donatedUsd(l, prices)
  const gave = l.donated > 0n || l.donatedSol > 0n
  /* The headline donated figure: the converted SOL for a converted pair, else the quote itself. */
  const headSol = l.quote.route === 'convert' && l.donated === 0n

  return (
    <>
      <section className="tok">
        <div className="wrap">
          <Link className="tok__back" to={EXPLORE}>Back to explore</Link>
          <div className="tok__head">
            <TokenImage uri={l.uri} symbol={l.symbol} className="tok__art" />
            <div style={{ minWidth: 0 }}>
              <div className="tok__sym mono">${l.symbol}</div>
              <h1 className="tok__name">{l.name}</h1>
            </div>
            <div className="tok__badges">
              {own && <span className="tag tag--live">Stonk Charity · The launchpad&rsquo;s own token</span>}
              {charity && <span className="tag tag--live">Pays {charity.name}</span>}
              <span className="tag">{stageTag(l.stage, l.progress)}</span>
            </div>
          </div>
          {l.stage === 'curve' && l.progress !== null && (
            <div className="prog" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(l.progress * 100)} aria-label="Progress to graduation">
              <span style={{ width: `${Math.min(100, l.progress * 100)}%` }} />
            </div>
          )}

          <div className="figs figs--3">
            <div className="fig"><div className="fig__k">Market cap</div><div className="fig__v">{fmtUsdCompact(capUsd(l, prices)) ?? DASH}</div></div>
            <div className="fig"><div className="fig__k">Charity share</div><div className="fig__v">{pct(l.charityBps)}<small>%</small></div></div>
            <div className="fig">
              <div className="fig__k">Donated</div>
              <div className="fig__v">{headSol ? fmtUnits(l.donatedSol, 9, 3) : fmtUnits(l.donated, asset.decimals, 3)}<small>{headSol ? 'SOL' : asset.symbol}</small></div>
              <div className="fig__sub">
                {[
                  gave && gaveUsd !== null ? `about ${fmtUsd(gaveUsd)}` : '',
                  !headSol && l.donatedSol > 0n ? `plus ${fmtAmount(l.donatedSol, SOL_ASSET, 3)} after conversion` : '',
                ].filter(Boolean).join(' · ')}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="section--alt">
        <div className="wrap">
          <div className="tok__cols">
            <div>
              <p className="eyebrow" style={{ justifyContent: 'center' }}>Fee distribution</p>
              <div className="ledger">
                <Row k="Charity" v={charity
                  ? <a className="charlink" href={charityPage(charity)} target="_blank" rel="noreferrer noopener">
                      {charity.logo && <img src={charity.logo} alt="" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none' }} />}
                      <span>{charity.name}</span>
                    </a>
                  : <span className="mono">{short(l.configId, 6)}</span>} />
                <Row k="Charity share" v={`${pct(l.charityBps)}%`} />
                <Row k="Paired with" v={<span className="pairtag">
                  <PairLogo pair={pair ?? { logo: null, symbol: asset.symbol }} className="pairtag__logo plogo" />
                  <span>{asset.symbol}</span>
                </span>} />
                <Row k="How the charity is paid" v={routeLine(l.quote.route, asset.symbol)} />
                <Row k="Donated so far" v={<>{amt(l.donated)}{gaveUsd !== null && gave && l.donatedSol === 0n && <span className="trow__sub"> · {fmtUsd(gaveUsd)}</span>}</>} />
                {(l.donatedSol > 0n || l.quote.route === 'convert') && (
                  <Row k="Donated as SOL, after conversion" v={fmtAmount(l.donatedSol, SOL_ASSET, 4)} />
                )}
                {l.donatedSol > 0n && gaveUsd !== null && <Row k="Donated in all" v={`about ${fmtUsd(gaveUsd)}`} />}
                <Row k="Booked for the charity, not yet donated" v={amt(l.charityOwed)} />
                {l.charitySolOwed > 0n && <Row k="Converted to SOL, not yet donated" v={fmtAmount(l.charitySolOwed, SOL_ASSET, 4)} />}
                <Row k="Earned, not yet split" v={amt(l.undistributed)} />
              </div>

              {l.legs.length > 0 && (
                <>
                  <p className="eyebrow" style={{ justifyContent: 'center', marginTop: 28 }}>The other {restPct}%</p>
                  <div className="legs">
                    {l.legs.map((leg, i) => (
                      <div className="leg" key={i}>
                        <div className="leg__top">
                          <span className="leg__who">{legLabel(leg)}</span>
                          <span className="leg__pct">{ofAll(leg.bps)}% of fees</span>
                        </div>
                        <div className="leg__nums">
                          <span><span className="leg__k">{leg.kind === 'burn' ? 'Waiting to buy' : 'Owed'}</span> {amt(leg.owed)}</span>
                          <span><span className="leg__k">{leg.kind === 'burn' ? 'Spent' : 'Paid'}</span> {amt(leg.paid)}</span>
                        </div>
                        {leg.kind === 'wallet' && leg.wallet && leg.owed > 0n && (
                          <div className="leg__act"><PayNow mint={l.mint} leg={i} recipient={leg.wallet} quoteMint={l.quote.mint} /></div>
                        )}
                        {(leg.kind === 'x' || leg.kind === 'github') && leg.owed > 0n && (
                          <div className="leg__act field__h">The account holder claims this on the <Link to="/claim">claim page</Link>.</div>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div>
              <p className="eyebrow" style={{ justifyContent: 'center' }}>Token details</p>
              <div className="ledger">
                <Row k="Token" v={ext(tokenExplorerUrl(l.mint), short(l.mint, 6), true)} />
                <Row k="Launched by" v={ext(accountUrl(l.creator), short(l.creator, 6), true)} />
                <Row k="Pool" v={ext(accountUrl(l.poolId), short(l.poolId, 6), true)} />
                <Row k="Supply" v={fmtUnits(l.supply, l.decimals, 0)} />
                <Row k="Launched" v={l.registeredAt > 0 ? new Date(l.registeredAt * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : DASH} />
                <Row k="Trade" v={ext(stonkfunUrl(l.mint), 'On StonkFun')} />
                <Row k="Explorer" v={ext(tokenExplorerUrl(l.mint), 'On Solscan')} />
              </div>
            </div>
          </div>

          <div className="dpair">
            <TokenDonations mint={l.mint} scan={donations} owed={l.charityOwed} owedAsset={asset} />
            {hasBurn && <TokenBurns mint={l.mint} symbol={l.symbol} decimals={l.decimals} spentIn={asset} />}
          </div>
        </div>
      </section>
    </>
  )
}
