import { useCallback, useEffect, useState } from 'react'
import type { Donation, DonationScan } from '../lib/donations.ts'
import { loadCharities, charityByConfig, charityPage, type Charity } from '../lib/charities.ts'
import { DASH, ago, fmtUnits, fmtUsd, plural, short, txUrl } from '../lib/format.ts'
import { assetUsd, donationAsset, donationsUsd, fmtAmount, totalsByAsset, type Asset, type Prices } from '../lib/money.ts'
import { useData } from '../lib/data.tsx'
import { tokenHref } from '../lib/router.ts'
import { Link } from './Link.tsx'

export const PAGE = 5

function useCharities() {
  const [cs, setCs] = useState<Charity[]>([])
  useEffect(() => { void loadCharities().then(setCs).catch(() => {}) }, [])
  return cs
}

type AssetOf = (r: Pick<Donation, 'asset' | 'mint'>) => Asset | null

/** Each donation's asset: SOL, or the launch's quote (its decimals and symbol). */
function useAssetOf(): AssetOf {
  const { launches, pairs } = useData()
  return useCallback((r) => donationAsset(r, launches, pairs), [launches, pairs])
}

/**
 * ⛔ The total is printed only when the index says it is COMPLETE; otherwise the rows still show
 * (each is provable on its own) but their sum would be a lower bound wearing a total's clothes.
 * ⛔⛔ Donations arrive in different assets: the total is in USD, each row at its own asset's price.
 * Per-asset amounts are shown beside it only while there are at most two assets.
 */
function Totals({ rows, complete, prices, assetOf }: { rows: Donation[]; complete: boolean; prices: Prices; assetOf: AssetOf }) {
  if (!rows.length || !complete) return null
  const sum = donationsUsd(rows, assetOf, prices)
  const per = [...totalsByAsset(rows)].map(([asset, v]) => ({ a: assetOf(rows.find((r) => r.asset === asset)!), v })).filter((x) => x.v > 0n)
  const known = per.every((x) => x.a)
  const nothingPriced = sum.unpriced > 0 && sum.usd === 0
  return (
    <div className="dtotals">
      {known && per.length > 0 && per.length <= 2 && per.map(({ a, v }) => (
        <div className="dtotal" key={a!.mint}><b>{fmtUnits(v, a!.decimals, 3)}</b><span>{a!.symbol} donated</span></div>
      ))}
      <div className="dtotal">
        <b>{nothingPriced ? DASH : fmtUsd(sum.usd)}</b>
        {sum.unpriced > 0 && !nothingPriced && <span>{`plus ${plural(sum.unpriced, 'donation')} not priced`}</span>}
      </div>
    </div>
  )
}

function List({ rows, charities, prices, showToken }: { rows: Donation[]; charities: Charity[]; prices: Prices; showToken: boolean }) {
  const [shown, setShown] = useState(PAGE)
  return (
    <>
      <ul className="dlist">
        {rows.slice(0, shown).map((r) => <DonationRow key={r.tx} r={r} charities={charities} prices={prices} showToken={showToken} />)}
      </ul>
      {shown < rows.length && (
        <div className="dmore">
          <button className="btn btn--sm" onClick={() => setShown((n) => n + PAGE)}>Load more</button>
        </div>
      )}
    </>
  )
}

/** Every donation this launchpad has made, newest first; each row links to its transaction. */
export function Donations() {
  const { donations, prices, launches } = useData()
  const charities = useCharities()
  const assetOf = useAssetOf()
  const rows = donations?.rows ?? []
  const symbols = Object.fromEntries(launches.map((l) => [l.mint, l.symbol]))
  return (
    <section className="section--alt" id="donations">
      <div className="wrap">
        {/* Same heading as Recent launches (operator, 8 Dec): eyebrow + h2, centred. */}
        <div className="head head--center" style={{ marginBottom: 22 }}>
          <p className="eyebrow">Donations</p>
          <h2>Donations</h2>
        </div>
        <Totals rows={rows} complete={!!donations?.complete} prices={prices} assetOf={assetOf} />
        {donations === null ? (
          <div className="empty">Reading the chain</div>
        ) : !donations.ok ? (
          <div className="empty">The donations register could not be read just now. The donations are on chain either way.</div>
        ) : rows.length === 0 ? (
          <div className="empty">No donations yet. The first launch to earn a fee starts this list.</div>
        ) : (
          <List rows={rows.map((r) => ({ ...r, symbol: symbols[r.mint] }))} charities={charities} prices={prices} showToken />
        )}
      </div>
    </section>
  )
}

export function DonationRow({ r, charities, prices, showToken }: { r: Donation & { symbol?: string }; charities: Charity[]; prices: Prices; showToken: boolean }) {
  const c = charities.length ? charityByConfig(charities, r.configId) : undefined
  const when = ago(r.at)
  const asset = useAssetOf()(r)
  const usd = asset ? assetUsd(r.lamports, asset, prices) : null
  return (
    <li className="drow">
      {c?.logo ? <img className="drow__logo" src={c.logo} alt="" loading="eager" decoding="async" /> : <div className="drow__logo drow__logo--none" aria-hidden="true" />}
      <div className="drow__main">
        <div className="drow__who">
          {c ? <a href={charityPage(c)} target="_blank" rel="noopener noreferrer">{c.name}</a> : <span className="drow__unknown mono">{short(r.configId, 6)}</span>}
          {when && <span className="drow__age"> · {when}</span>}
        </div>
        <div className="drow__amt">
          {asset ? <>{fmtUnits(r.lamports, asset.decimals, 4)} <span>{asset.symbol}</span></> : <>{DASH} <span className="mono">{short(r.asset)}</span></>}
          {usd !== null && <span className="drow__sub"> · {fmtUsd(usd)}</span>}
          {showToken && <span className="drow__sub"> · from <Link to={tokenHref(r.mint)}>{r.symbol ? `$${r.symbol}` : short(r.mint)}</Link></span>}
        </div>
      </div>
      <a className="btn btn--sm drow__tx" href={txUrl(r.tx)} target="_blank" rel="noopener noreferrer">View tx</a>
    </li>
  )
}

/** One launch's own donations, for its page. */
export function TokenDonations({ mint, scan, owed, owedAsset }: { mint: string; scan: DonationScan | null; owed: bigint; owedAsset: Asset }) {
  const charities = useCharities()
  const { prices } = useData()
  const assetOf = useAssetOf()
  const rows = scan?.ok ? scan.rows.filter((r) => r.mint === mint) : []
  return (
    <div className="sect sect--center">
      <div className="sect__head">
        <div>
          <h3 className="sect__title">Donations{scan?.ok && rows.length > 0 && <span className="sect__count">{rows.length}</span>}</h3>
          <p className="sect__blurb">Every donation this token&rsquo;s fees have made, each with its transaction.</p>
        </div>
        <Totals rows={rows} complete={!!scan?.complete} prices={prices} assetOf={assetOf} />
      </div>
      {scan === null ? (
        <div className="empty">Reading the chain</div>
      ) : !scan.ok ? (
        <div className="empty">The donations register could not be read just now. The donations are on chain either way.</div>
      ) : rows.length === 0 ? (
        <div className="empty">
          {owed > 0n
            ? <><b>{fmtAmount(owed, owedAsset, 4)}</b> is booked for this charity and goes out with the next donation.</>
            : <>Nothing donated from this token yet. Its charity&rsquo;s share is donated as fees come in.</>}
        </div>
      ) : (
        <List rows={rows} charities={charities} prices={prices} showToken={false} />
      )}
    </div>
  )
}
