import { XIcon, GithubIcon } from './Header.tsx'
import { useSession } from '../lib/session.tsx'
import { signInUrl, type Provider } from '../lib/identityApi.ts'

/**
 * "Connect X" / "Connect GitHub". ⛔ Only providers the SERVER can complete are offered.
 * ⚠ An anchor, never a fetch: OAuth is a full page navigation to the provider and back.
 */
export function ProviderIcon({ provider }: { provider: Provider }) {
  return <span className="pico" aria-hidden="true">{provider === 'x' ? <XIcon /> : <GithubIcon />}</span>
}

export const providerLabel = (p: Provider) => (p === 'x' ? 'X' : 'GitHub')

export function ConnectButtons({ variant = 'ink', onNavigate }: { variant?: 'ink' | 'item' | 'row'; onNavigate?: () => void }) {
  const session = useSession()
  const missing = session.providers.filter((p) => !session.has(p.name))
  if (missing.length === 0) return null

  if (variant === 'row') {
    return (
      <>
        {missing.map((p) => (
          <a key={p.name} className="wbtn" href={signInUrl(p.name)} onClick={onNavigate}>
            <span className="wbtn__mark"><ProviderIcon provider={p.name} /></span>
            <span className="wbtn__name">{p.label}</span>
            <span className="wbtn__go">Connect</span>
          </a>
        ))}
      </>
    )
  }

  return (
    <>
      {missing.map((p) => (
        <a key={p.name} className={variant === 'ink' ? 'btn btn--ink connect' : 'profile__item connect connect--item'}
          href={signInUrl(p.name)} onClick={onNavigate}>
          <ProviderIcon provider={p.name} />
          <span>{variant === 'item' ? `Connect ${p.label}` : `Sign in with ${p.label}`}</span>
        </a>
      ))}
    </>
  )
}
