import { useEffect, useRef, useState } from 'react'
import { useWallet } from '../lib/wallet.tsx'
import { short } from '../lib/format.ts'
import { CLAIM, MY_TOKENS, onNavClick } from '../lib/router.ts'
import { useSession } from '../lib/session.tsx'
import { profileUrl } from '../lib/identityApi.ts'
import { ConnectButtons, ProviderIcon } from './ConnectAccount.tsx'

/**
 * The connected identities menu. ⚠⚠ Everything here is a link, a read or a disconnect: nothing in a
 * header dropdown moves money. ⛔ It works with either identity alone.
 */
export function ProfileMenu({ onOpenPicker }: { onOpenPicker: () => void }) {
  const { address, walletName, disconnect } = useWallet()
  const session = useSession()
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  const users = session.users
  if (!address && users.length === 0) {
    return <button className="btn btn--ink btn--sm" onClick={onOpenPicker}>Connect</button>
  }

  /* ⚠ The WALLET wins the trigger: it is the identity that signs. */
  const trigger = address ? short(address) : (users[0]?.handle ?? '')

  const copy = () => {
    void navigator.clipboard?.writeText(address ?? '').then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    }).catch(() => {})
  }

  return (
    <div className="profile" ref={box}>
      <button className={`btn btn--sm profile__trigger${open ? ' is-open' : ''}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {!address && users[0]?.avatar ? <img className="profile__avatar" src={users[0].avatar} alt="" /> : <span className="profile__dot" aria-hidden="true" />}
        <span className={address ? 'mono' : 'profile__name'}>{trigger}</span>
      </button>

      {open && (
        <div className="profile__menu" role="menu">
          {address && (
            <div className="profile__head">
              <span className="profile__addr mono" title={walletName ?? undefined}>{short(address, 6)}</span>
              <button className="profile__copy" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
            </div>
          )}

          {users.map((u) => (
            <div key={u.provider} className="profile__acct">
              {u.avatar ? <img className="profile__avatar" src={u.avatar} alt="" /> : <span className="profile__dot" aria-hidden="true" />}
              <span className="profile__handle">{u.handle}</span>
              <a className="profile__go" href={profileUrl(u)} target="_blank" rel="noreferrer noopener"
                aria-label={`Open @${u.handle} on ${u.provider === 'x' ? 'X' : 'GitHub'}`}>
                <ProviderIcon provider={u.provider} />
              </a>
            </div>
          ))}

          {session.stub && <p className="profile__warn">Sign-in is STUBBED on this deployment. Anyone can sign in as anyone.</p>}

          <a className="profile__item" role="menuitem" href={MY_TOKENS} onClick={(e) => { onNavClick(MY_TOKENS)(e); setOpen(false) }}>My tokens</a>
          <a className="profile__item" role="menuitem" href={CLAIM} onClick={(e) => { onNavClick(CLAIM)(e); setOpen(false) }}>Claim fees</a>

          <div className="profile__sep" />

          {!address && (
            <button className="profile__item" role="menuitem" onClick={() => { onOpenPicker(); setOpen(false) }}>Connect a wallet</button>
          )}
          <ConnectButtons variant="item" onNavigate={() => setOpen(false)} />

          {users.map((u) => (
            <button key={u.provider} className="profile__item profile__item--danger" role="menuitem"
              onClick={() => { void session.signOut(u.provider); setOpen(false) }}>
              Disconnect {u.provider === 'x' ? 'X' : 'GitHub'}
            </button>
          ))}
          {address && (
            <button className="profile__item profile__item--danger" role="menuitem" onClick={() => { disconnect(); setOpen(false) }}>
              Disconnect wallet
            </button>
          )}
        </div>
      )}
    </div>
  )
}
