import { useState } from 'react'
import { useWallet } from '../lib/wallet.tsx'
import { useData } from '../lib/data.tsx'
import { txUrl } from '../lib/format.ts'
import { openWalletPicker } from '../lib/picker.ts'

/**
 * Sends a wallet leg what it is owed, in the launch's quote, from the vault. The connected wallet pays
 * the network fee (and on a token pair, the recipient's token account deposit if it has none yet).
 */
export function PayNow({ mint, leg, recipient, quoteMint }: { mint: string; leg: number; recipient: string; quoteMint?: string }) {
  const { publicKey, signTransactions } = useWallet()
  const { refresh } = useData()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null)

  if (!publicKey) {
    return <button className="btn btn--sm" onClick={openWalletPicker}>Connect to pay now</button>
  }

  const go = async () => {
    setBusy(true); setMsg(null)
    try {
      const { payWallet } = await import('../lib/payout.ts')
      const r = await payWallet({ payer: publicKey, mint, leg, recipient, quoteMint, signTransactions })
      if (r.ok) { setMsg({ ok: true, text: 'Paid.', sig: r.sig }); refresh() }
      else setMsg({ ok: false, text: r.error, sig: r.sig })
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className="paynow">
      <button className="btn btn--ink btn--sm" disabled={busy} onClick={() => void go()}>{busy ? 'Paying' : 'Pay now'}</button>
      {msg && (
        <span className={msg.ok ? 'paynow__ok' : 'field__err paynow__err'}>
          {msg.text}{msg.sig && <> <a href={txUrl(msg.sig)} target="_blank" rel="noreferrer noopener">View tx</a></>}
        </span>
      )}
    </span>
  )
}
