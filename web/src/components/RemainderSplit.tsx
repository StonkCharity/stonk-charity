import { useEffect, useRef, useState } from 'react'
import { useSession } from '../lib/session.tsx'
import { resolveHandle, type Provider } from '../lib/identityApi.ts'
import { ProviderIcon } from './ConnectAccount.tsx'
import {
  KIND_LABEL, MAX_LEGS, maxSharePct, newId, normaliseHandle, rebalance, withShare,
  type Recipient, type RecipientKind, type RemainderState,
} from '../lib/remainder.ts'

/** What happens to the fees the charity does not take: a burn toggle and up to five legs in all. */
export function RemainderSplit({ value, onChange, charityBps }: { value: RemainderState; onChange: (next: RemainderState) => void; charityBps: number }) {
  const session = useSession()
  const remainderPct = (10000 - charityBps) / 100
  /** ⚠ Only account kinds the SERVER can resolve. */
  const kinds: RecipientKind[] = ['wallet', ...(session.providers.map((p) => p.name) as RecipientKind[])]
  const legs = value.recipients.length + (value.burn.on ? 1 : 0)
  const maxPct = maxSharePct(value)

  const setRecipient = (id: string, patch: Partial<Recipient>) =>
    onChange({ ...value, recipients: value.recipients.map((x) => (x.id === id ? { ...x, ...patch } : x)) })
  const addRecipient = () => onChange(rebalance({ ...value, recipients: [...value.recipients, { id: newId(), kind: 'wallet', value: '', resolved: null, bps: 0 }] }))
  const removeRecipient = (id: string) => onChange(rebalance({ ...value, recipients: value.recipients.filter((x) => x.id !== id) }))
  const toggleBurn = () => onChange(rebalance({ ...value, burn: { ...value.burn, on: !value.burn.on } }))
  const ofAll = (bps: number) => { const n = (bps / 10000) * remainderPct; return n % 1 === 0 ? n : Number(n.toFixed(1)) }
  const setShare = (key: string, typed: number) => onChange(withShare(value, key, typed))

  return (
    <div className="field">
      <label className="field__l">What happens to the rest <span className="field__dim">({remainderPct}% of fees)</span></label>

      <div className={`burnrow${value.burn.on ? ' is-on' : ''}`}>
        <button type="button" className={`sw${value.burn.on ? ' is-on' : ''}`} role="switch" aria-checked={value.burn.on}
          aria-label="Buyback and burn" onClick={toggleBurn} disabled={!value.burn.on && legs >= MAX_LEGS}>
          <span className="sw__dot" />
        </button>
        <span className="burnrow__name">Buyback and burn</span>
        {value.burn.on && legs > 1 && (
          <span className="pctbox">
            <input className="pctbox__in" type="number" min={1} max={maxPct} step={1} value={Math.round(value.burn.bps / 100)}
              onChange={(e) => setShare('burn', Number(e.target.value))} aria-label="Buyback and burn share" />
            <span className="pctbox__u">%</span>
          </span>
        )}
      </div>
      {value.burn.on && (
        <p className="recip__hint burnrow__hint">
          Buys the token on its own pool and burns it, permanently reducing the supply.
          {value.burn.bps > 0 && <> <strong>{ofAll(value.burn.bps)}% of all fees.</strong></>}
        </p>
      )}

      <div className="recips">
        {value.recipients.map((x) => (
          <RecipientRow key={x.id} r={x} kinds={kinds} showShare={legs > 1} maxPct={maxPct} canRemove={legs > 1}
            ofAll={ofAll(x.bps)}
            onPatch={(patch) => setRecipient(x.id, patch)} onShare={(p) => setShare(x.id, p)} onRemove={() => removeRecipient(x.id)} />
        ))}
      </div>

      <div className="recips__foot">
        <button type="button" className="btn btn--sm" onClick={addRecipient} disabled={legs >= MAX_LEGS}>Add a recipient</button>
        {legs >= MAX_LEGS && <span className="field__h">Five recipients at most, burn included.</span>}
      </div>
    </div>
  )
}

/** ⚠ The handle lookup is DEBOUNCED: every X lookup is paid for. */
function RecipientRow({ r, kinds, showShare, maxPct, canRemove, ofAll, onPatch, onShare, onRemove }: {
  r: Recipient; kinds: RecipientKind[]; showShare: boolean; maxPct: number; canRemove: boolean; ofAll: number
  onPatch: (patch: Partial<Recipient>) => void; onShare: (pct: number) => void; onRemove: () => void
}) {
  const [looking, setLooking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<number | null>(null)

  useEffect(() => {
    if (timer.current) window.clearTimeout(timer.current)
    if (r.kind === 'wallet') { setError(null); setLooking(false); return }
    const typed = normaliseHandle(r.value)
    if (!typed) { setError(null); setLooking(false); return }
    if (r.resolved && r.resolved.handle.toLowerCase() === typed.toLowerCase() && r.resolved.provider === r.kind) return
    setLooking(true)
    setError(null)
    timer.current = window.setTimeout(async () => {
      const found = await resolveHandle(r.kind as Provider, typed)
      setLooking(false)
      if (!found.ok) { setError(found.error); return }
      if (!found.user) { setError('No such account'); return }
      onPatch({ resolved: found.user })
    }, 500)
    return () => { if (timer.current) window.clearTimeout(timer.current) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.value, r.kind])

  return (
    <div className="recip">
      <div className="recip__row">
        <span className="recip__kind">
          {r.kind !== 'wallet' && <ProviderIcon provider={r.kind as Provider} />}
          {/* ⛔⛔ Changing the kind clears the value AND the resolved account: an address is not a handle. */}
          <select className="recip__sel" value={r.kind} aria-label="Recipient type"
            onChange={(e) => onPatch({ kind: e.target.value as RecipientKind, value: '', resolved: null })}>
            {kinds.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </span>
        <input className={`input recip__val${r.kind === 'wallet' ? ' mono' : ''}`} aria-label="Recipient"
          placeholder={r.kind === 'wallet' ? 'Solana address' : r.kind === 'x' ? '@handle' : 'username'}
          value={r.value} spellCheck={false} autoCapitalize="off" autoCorrect="off"
          onChange={(e) => onPatch({ value: e.target.value, resolved: null })} />
        {showShare && (
          <span className="pctbox">
            <input className="pctbox__in" type="number" min={1} max={maxPct} step={1} value={Math.round(r.bps / 100)}
              onChange={(e) => onShare(Number(e.target.value))} aria-label="Recipient share" />
            <span className="pctbox__u">%</span>
          </span>
        )}
        <button type="button" className="recip__x" onClick={onRemove} disabled={!canRemove} aria-label="Remove this recipient"
          title={canRemove ? 'Remove' : 'At least one destination is required'}>×</button>
      </div>
      {(looking || error || r.resolved || showShare) && (
        <p className="recip__hint">
          {looking && 'Looking that up'}
          {!looking && error && <span className="recip__err">{error}</span>}
          {!looking && !error && r.resolved && (
            <><strong>{r.resolved.name || r.resolved.handle}</strong> · @{r.resolved.handle} · {r.kind === 'x' ? 'X' : 'GitHub'} id {r.resolved.id}{showShare ? ' · ' : ''}</>
          )}
          {!looking && showShare && <>{ofAll}% of all fees</>}
        </p>
      )}
    </div>
  )
}
