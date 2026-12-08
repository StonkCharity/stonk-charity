import { useMemo } from 'react'
import { useWallet } from '../lib/wallet.tsx'
import { useData } from '../lib/data.tsx'
import { launchesBy } from '../lib/launches.ts'
import { CLAIM, LAUNCH } from '../lib/router.ts'
import { Link } from './Link.tsx'
import { Ledger } from './LedgerSection.tsx'

/**
 * The launches made by the connected wallet (the Terms account records who paid for the launch).
 * ⛔ NOT CONNECTED and CONNECTED WITH NOTHING are different situations with different fixes.
 */
export function MyTokens() {
  const { address } = useWallet()
  const { launches, loading, failed } = useData()
  const mine = useMemo(() => launchesBy(launches, address), [launches, address])
  return (
    <section className="page">
      <div className="wrap">
        <div className="chead">
          <p className="eyebrow" style={{ justifyContent: 'center' }}>My tokens</p>
          <h1 className="chead__h">Your launches</h1>
        </div>
        {!address ? (
          <div className="empty">Connect a wallet to see the tokens it has launched.</div>
        ) : (
          <>
            <Ledger rows={mine} loading={loading} failed={failed} empty="This wallet has not launched anything here." />
            <div className="btnrow">
              <Link className="btn btn--ink btn--lg" to={LAUNCH}>Launch a token</Link>
              {mine.length > 0 && <Link className="btn btn--lg" to={CLAIM}>Claim fees</Link>}
            </div>
          </>
        )}
      </div>
    </section>
  )
}
