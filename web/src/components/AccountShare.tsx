import { useEffect, useState } from 'react'
import { accountById, profileUrl, type Identity, type Provider } from '../lib/identityApi.ts'
import { ProviderIcon } from './ConnectAccount.tsx'

/**
 * The account a share pays, named and linked.
 *
 * ⛔⛔ THE CHAIN HAS THE ID, NEVER THE HANDLE. Handles can be released and re-registered, so the id is
 * resolved fresh every time it is shown. ⚠ Degrades to "an X account": the share is the fact, the
 * name is a courtesy that must never break the row.
 */
export function AccountShare({ kind, id }: { kind: Provider; id: string }) {
  const [who, setWho] = useState<Identity | null>(null)
  useEffect(() => {
    if (!/^[0-9]{1,20}$/.test(id)) return
    let live = true
    void accountById(kind, id).then((u) => { if (live) setWho(u) })
    return () => { live = false }
  }, [kind, id])

  const label = kind === 'x' ? 'X' : 'GitHub'
  if (!who) return <span className="acctlink acctlink--plain"><ProviderIcon provider={kind} /><span>An {label} account (id {id})</span></span>
  return (
    <a className="acctlink" href={profileUrl(who)} target="_blank" rel="noreferrer noopener" title={`Open @${who.handle} on ${label}`}>
      <ProviderIcon provider={kind} />
      <span>@{who.handle}</span>
    </a>
  )
}
