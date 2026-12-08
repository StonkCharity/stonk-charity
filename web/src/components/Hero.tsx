import { useMemo, useState } from 'react'
import { useData } from '../lib/data.tsx'
import { useSite } from '../lib/site.tsx'
import { DASH, fmtUsd, plural } from '../lib/format.ts'
import { totalDonatedUsd } from '../lib/money.ts'
import { MIN_CHARITY_BPS } from '../lib/constants.ts'
import { HOW, LAUNCH } from '../lib/router.ts'
import { Link } from './Link.tsx'
import { Mark } from './Header.tsx'

/**
 * Our own token's address under the hero buttons, click to copy; "CA: TBA" until it exists (operator's
 * choice, 8 Dec, same as Pons and Montra Charity).
 */
function CaStrip() {
  const { token } = useSite()
  const [copied, setCopied] = useState(false)
  /* ⚠ Plain text, not a button, while there is nothing to copy (Montra/Pons): a copy control around
     TBA does nothing when pressed. Fills in by itself when the watcher records our token. */
  if (!token) {
    return (
      <p className="ca ca--tba">
        <span className="ca__k">CA:</span>
        <span className="ca__v">TBA</span>
      </p>
    )
  }
  const ca = token.mint
  const copy = () => {
    void navigator.clipboard?.writeText(ca).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }).catch(() => {})
  }
  return (
    <button type="button" className={`ca ca--btn${copied ? ' is-copied' : ''}`} onClick={copy}
      title="Copy the contract address" aria-label={`Copy the contract address ${ca}`}>
      <span className="ca__k">CA:</span>
      <span className="ca__v mono">{ca}</span>
      <span className="ca__say" aria-live="polite">{copied ? 'Copied' : ''}</span>
    </button>
  )
}

/**
 * ⭐⭐ The split is the one big object on the page. A launchpad hero is usually a picture of a thing;
 * here the thing is a rule about money, and drawing the rule says more than an illustration would.
 */
export function Hero() {
  const { launches, loading, failed, prices } = useData()
  /* ⛔ The donated total comes from each launch's Terms account (exact, on chain), and is only
     printed when the list was actually read: a failed read is a dash, never 0.
     ⛔⛔ Launches pair with different quotes, so the total is summed in USD (each launch at its own
     quote's price, plus SOL converted for its charity), never by adding different tokens' units. */
  const donated = useMemo(() => totalDonatedUsd(launches, prices), [launches, prices])
  const read = !loading && !(failed && launches.length === 0)
  /* Nothing priced while something donated: the figure is unknown, not $0. */
  const unknown = donated.unpriced > 0 && donated.usd === 0

  return (
    <section className="hero" id="top">
      <div className="wrap">
        <div className="hero__in">
          <Mark size="lg" />
          <h1>Stonk Charity</h1>

          <div className="hero__cta">
            <Link className="btn btn--ink btn--lg" to={LAUNCH}>Launch a token</Link>
            <Link className="btn btn--lg" to={HOW}>How it works</Link>
          </div>
          <CaStrip />
        </div>

        <div className="stats">
          <div className="stat">
            <div className="stat__k">Donated to charities</div>
            <div className="stat__v">{read && !unknown ? fmtUsd(donated.usd) : DASH}</div>
            <div className="stat__sub">{read && donated.unpriced > 0 && !unknown ? `plus ${plural(donated.unpriced, 'launch', 'launches')} not priced right now` : ''}</div>
          </div>
          <div className="stat">
            <div className="stat__k">Charity launches</div>
            <div className="stat__v">{read ? launches.length.toLocaleString('en-US') : DASH}</div>
            <div className="stat__sub" />
          </div>
          <div className="stat">
            <div className="stat__k">Minimum charity share</div>
            <div className="stat__v">{MIN_CHARITY_BPS / 100}<small>%</small></div>
            <div className="stat__sub" />
          </div>
        </div>
      </div>
    </section>
  )
}
