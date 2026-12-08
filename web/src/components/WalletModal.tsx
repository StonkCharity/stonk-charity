import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { INSTALL_LINKS, useWallet } from '../lib/wallet.tsx'
import { useSession } from '../lib/session.tsx'
import { ConnectButtons } from './ConnectAccount.tsx'

/**
 * The connect dialog: a WALLET (who you are on chain) and an ACCOUNT on X or GitHub (who you are to a
 * launch that names you as a payee), in headed sections because they are not interchangeable.
 *
 * 🔴🔴 RENDERED INTO document.body. The header carries `backdrop-filter`, which makes it the
 * containing block for `position: fixed` descendants: written inline, the overlay covered only the
 * 72px header and the dialog was clipped to a sliver.
 *
 * ⚠ Closed by Escape and by a click on the backdrop; the page behind does not scroll.
 */
export function WalletModal({ onClose }: { onClose: () => void }) {
  const { wallets, connect, connecting, error } = useWallet()
  const session = useSession()
  const accounts = session.providers.filter((p) => !session.has(p.name))

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [onClose])

  return createPortal(
    <div className="overlay" onMouseDown={onClose} role="presentation">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="wallet-title" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal__head">
          <h3 id="wallet-title">Connect</h3>
          <button className="modal__x" onClick={onClose} aria-label="Close" autoFocus>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
            </svg>
          </button>
        </div>

        {accounts.length > 0 && <p className="wsec">Wallet</p>}

        {wallets.length === 0 ? (
          <>
            <p className="modal__note">No Solana wallet announced itself to this page. Install one of these, then reload.</p>
            <div className="wlist">
              {INSTALL_LINKS.map((w) => (
                <a key={w.name} className="wbtn" href={w.url} target="_blank" rel="noreferrer noopener">
                  <span className="wbtn__blank" aria-hidden="true" />
                  <span className="wbtn__name">{w.name}</span>
                  <span className="wbtn__go">Install</span>
                </a>
              ))}
            </div>
          </>
        ) : (
          <div className="wlist">
            {wallets.map((w) => (
              <button key={w.name} className="wbtn" disabled={connecting}
                onClick={async () => { await connect(w); onClose() }}>
                {w.icon ? <img src={w.icon} alt="" /> : <span className="wbtn__blank" aria-hidden="true" />}
                <span className="wbtn__name">{w.name}</span>
                <span className="wbtn__go">{connecting ? '' : 'Connect'}</span>
              </button>
            ))}
          </div>
        )}

        {accounts.length > 0 && (
          <>
            <div className="wsec__rule" />
            <p className="wsec">Account</p>
            <div className="wlist"><ConnectButtons variant="row" /></div>
          </>
        )}

        {error && <p className="field__err" style={{ marginTop: 14 }}>{error}</p>}
      </div>
    </div>,
    document.body,
  )
}
