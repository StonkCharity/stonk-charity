import { useCallback, useEffect, useState } from 'react'
import { fetchBurns, totalBurned, type BurnScan } from '../lib/burns.ts'
import { ago, fmtUnits, txUrl } from '../lib/format.ts'
import { fmtAmount, SOL_ASSET, type Asset } from '../lib/money.ts'
import { PAGE } from './Donations.tsx'

/**
 * Every buy-back and burn this token's burn share has paid for, the mirror of its donations.
 * ⛔⛔ The read failing is its own state, never "nothing burned yet".
 */
/** `spentIn`: the launch's quote; a burn's `spent` is in its base units. */
export function TokenBurns({ mint, symbol, decimals, spentIn = SOL_ASSET }: { mint: string; symbol: string; decimals: number; spentIn?: Asset }) {
  const [scan, setScan] = useState<BurnScan | null>(null)
  const [shown, setShown] = useState(PAGE)
  const load = useCallback(() => {
    setScan(null)
    void fetchBurns(mint).then(setScan)
  }, [mint])
  useEffect(load, [load])
  const rows = scan?.rows ?? []

  return (
    <div className="sect sect--center">
      <div className="sect__head">
        <div>
          <h3 className="sect__title">Burns{scan?.ok && rows.length > 0 && <span className="sect__count">{rows.length}</span>}</h3>
          <p className="sect__blurb">Every buy-back this token&rsquo;s burn share has paid for.</p>
        </div>
        {scan?.ok && scan.complete && rows.length > 0 && (
          <div className="dtotals"><div className="dtotal"><b>{fmtUnits(totalBurned(rows), decimals, 2)}</b><span>${symbol} burned</span></div></div>
        )}
      </div>
      {scan === null ? (
        <div className="empty">Reading the chain</div>
      ) : !scan.ok ? (
        <div className="empty">
          The burns register could not be read just now. The burns are on chain either way.
          <div className="dmore"><button className="btn btn--sm" onClick={load}>Try again</button></div>
        </div>
      ) : rows.length === 0 ? (
        <div className="empty">Nothing burned yet. The burn share buys this token and destroys it once enough has built up.</div>
      ) : (
        <>
          <ul className="dlist">
            {rows.slice(0, shown).map((r) => (
              <li className="drow" key={r.tx}>
                <div className="drow__logo drow__logo--none" aria-hidden="true" />
                <div className="drow__main">
                  <div className="drow__who"><span className="drow__kind">Bought and burned</span>{r.at && <span className="drow__age"> · {ago(r.at)}</span>}</div>
                  <div className="drow__amt">
                    {fmtUnits(r.burned, decimals, 2)} <span>${symbol}</span>
                    {r.spent > 0n && <span className="drow__sub"> · {fmtAmount(r.spent, spentIn, 4)}</span>}
                  </div>
                </div>
                <a className="btn btn--sm drow__tx" href={txUrl(r.tx)} target="_blank" rel="noopener noreferrer">View tx</a>
              </li>
            ))}
          </ul>
          {shown < rows.length && <div className="dmore"><button className="btn btn--sm" onClick={() => setShown((n) => n + PAGE)}>Load more</button></div>}
        </>
      )}
    </div>
  )
}
