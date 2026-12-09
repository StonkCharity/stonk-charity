import { useEffect, useState } from 'react'
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import { useWallet } from '../lib/wallet.tsx'
import { rpc, sendAndConfirm } from '../lib/rpc.ts'
import { closeProgramIx, parseProgramData, programDataAddress } from '../../../lib/upgrade.ts'
import { PROGRAM_ID } from '../../../lib/charity.ts'

/**
 * Private: close the program for good, signed by the upgrade authority's wallet. Not linked anywhere.
 * ⛔ The rent goes to the address the operator named (9 Dec 2026), fixed here, never typed in.
 */
const RECIPIENT = new PublicKey('himYSjpEF2wmuMEMK56RZf9hM77YxDGkitCor9EJPBP')

export function AdminClose() {
  const w = useWallet()
  const [state, setState] = useState<{ lamports: number; authority: string | null } | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)

  const read = async () => {
    try {
      const a = await rpc().getAccountInfo(programDataAddress, 'confirmed')
      setState(a ? { lamports: a.lamports, authority: parseProgramData(a.data).authority?.toBase58() ?? null } : null)
    } catch {
      setState(undefined)
    }
  }
  useEffect(() => { void read() }, [])

  const isAuthority = !!state && !!w.address && state.authority === w.address
  const sign = async () => {
    if (!w.publicKey || !isAuthority) return
    setBusy(true)
    setResult(null)
    try {
      const c = rpc()
      const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash('confirmed')
      const msg = new TransactionMessage({
        payerKey: w.publicKey,
        recentBlockhash: blockhash,
        instructions: [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }), closeProgramIx({ authority: w.publicKey, recipient: RECIPIENT })],
      }).compileToV0Message()
      const [signed] = await w.signTransactions([new VersionedTransaction(msg)])
      const out = await sendAndConfirm(c, signed.serialize(), lastValidBlockHeight)
      setResult(out.state === 'confirmed' ? `Closed. Transaction ${out.sig}` : `Not confirmed: ${JSON.stringify(out)}`)
      await read()
    } catch (e) {
      setResult(`Nothing was closed: ${String((e as Error)?.message ?? e).slice(0, 300)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="page">
      <div className="wrap" style={{ maxWidth: 720 }}>
        <div className="chead">
          <p className="eyebrow" style={{ justifyContent: 'center' }}>Admin</p>
          <h1 className="chead__h">Close the program</h1>
        </div>
        <div className="panel" style={{ padding: 24 }}>
          <p className="mono" style={{ fontSize: 13, wordBreak: 'break-all' }}>Program {PROGRAM_ID.toBase58()}</p>
          {state === undefined ? <p>Reading the program</p> : state === null ? <p>The program is closed.</p> : (
            <>
              <ul style={{ margin: '16px 0', paddingLeft: 18 }}>
                <li>Rent returned: {(state.lamports / 1e9).toFixed(6)} SOL</li>
                <li>Sent to: <span className="mono">{RECIPIENT.toBase58()}</span></li>
                <li>Upgrade authority: <span className="mono">{state.authority ?? 'none'}</span></li>
                <li>Connected wallet: <span className="mono">{w.address ?? 'not connected (use Connect at the top)'}</span></li>
                {w.address && !isAuthority && <li style={{ color: 'var(--danger, #b42318)' }}>Connect the upgrade authority to close.</li>}
              </ul>
              <p>This cannot be undone. The program can never run again, and SOL left in any launch vault stays there for good.</p>
              {isAuthority ? (
                <button type="button" className="btn btn--ink btn--lg" disabled={busy} onClick={() => void sign()}>{busy ? 'Waiting for the wallet' : 'Sign close'}</button>
              ) : null}
            </>
          )}
          {result ? <p style={{ marginTop: 16, wordBreak: 'break-all' }}>{result}</p> : null}
        </div>
      </div>
    </section>
  )
}
