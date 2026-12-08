import { useEffect, useState } from 'react'
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import { useWallet } from '../lib/wallet.tsx'
import { rpc, sendAndConfirm } from '../lib/rpc.ts'
import { checkUpgrade, upgradeIx, type UpgradeCheck } from '../../../lib/upgrade.ts'
import { PROGRAM_ID } from '../../../lib/charity.ts'

type Release = { buffer: string; sha256: string; length: number } | null

/**
 * Private: the program upgrade, signed by the upgrade authority's wallet. Not linked anywhere.
 * ⛔ The button exists only when every check passes: the buffer's bytes hash to the reviewed build,
 * its authority is the program's upgrade authority, and the connected wallet is that authority.
 */
export function AdminUpgrade() {
  const w = useWallet()
  const [release, setRelease] = useState<Release | undefined>(undefined)
  const [check, setCheck] = useState<UpgradeCheck | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      try {
        const r = await (await fetch('/api/site', { cache: 'no-store' })).json()
        const u = r?.config?.upgrade
        setRelease(u && u.buffer && u.sha256 && u.length ? { buffer: u.buffer, sha256: u.sha256, length: Number(u.length) } : null)
      } catch {
        setRelease(null)
      }
    })()
  }, [])

  useEffect(() => {
    if (!release) return
    void (async () => {
      setCheck(await checkUpgrade(rpc(), { buffer: new PublicKey(release.buffer), expectedSha256: release.sha256, expectedLength: release.length, signer: w.publicKey }).catch((e) => ({ ok: false, problems: [String(e?.message ?? e)], bufferSha: null, authority: null, bufferAuthority: null })))
    })()
  }, [release, w.publicKey])

  const sign = async () => {
    if (!release || !w.publicKey || !check?.ok) return
    setBusy(true)
    setResult(null)
    try {
      const c = rpc()
      const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash('confirmed')
      const msg = new TransactionMessage({
        payerKey: w.publicKey,
        recentBlockhash: blockhash,
        instructions: [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }), upgradeIx({ buffer: new PublicKey(release.buffer), authority: w.publicKey })],
      }).compileToV0Message()
      const [signed] = await w.signTransactions([new VersionedTransaction(msg)])
      const out = await sendAndConfirm(c, signed.serialize(), lastValidBlockHeight)
      setResult(out.state === 'confirmed' ? `Upgraded. Transaction ${out.sig}` : `Not confirmed: ${JSON.stringify(out)}`)
    } catch (e) {
      setResult(`Nothing was upgraded: ${String((e as Error)?.message ?? e).slice(0, 300)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="page">
      <div className="wrap" style={{ maxWidth: 720 }}>
        <div className="chead">
          <p className="eyebrow" style={{ justifyContent: 'center' }}>Admin</p>
          <h1 className="chead__h">Program upgrade</h1>
        </div>
        <div className="panel" style={{ padding: 24 }}>
          <p className="mono" style={{ fontSize: 13, wordBreak: 'break-all' }}>Program {PROGRAM_ID.toBase58()}</p>
          {release === undefined ? <p>Reading the release</p> : release === null ? <p>No upgrade is staged.</p> : (
            <>
              <p className="mono" style={{ fontSize: 13, wordBreak: 'break-all' }}>Buffer {release.buffer}</p>
              <p className="mono" style={{ fontSize: 13, wordBreak: 'break-all' }}>Expected build sha256 {release.sha256} ({release.length.toLocaleString('en-US')} bytes)</p>
              {check === null ? <p>Checking the buffer on chain</p> : (
                <ul style={{ margin: '16px 0', paddingLeft: 18 }}>
                  <li>Buffer bytes: {check.bufferSha === release.sha256 ? 'match the reviewed build' : `do not match (${check.bufferSha ?? 'unread'})`}</li>
                  <li>Upgrade authority: <span className="mono">{check.authority ?? 'none'}</span></li>
                  <li>Buffer authority: <span className="mono">{check.bufferAuthority ?? 'none'}</span></li>
                  <li>Connected wallet: <span className="mono">{w.address ?? 'not connected (use Connect at the top)'}</span></li>
                  {check.problems.map((p) => <li key={p} style={{ color: 'var(--danger, #b42318)' }}>{p}</li>)}
                </ul>
              )}
              {check?.ok && w.publicKey ? (
                <button type="button" className="btn btn--ink btn--lg" disabled={busy} onClick={() => void sign()}>{busy ? 'Waiting for the wallet' : 'Sign upgrade'}</button>
              ) : null}
              {result ? <p style={{ marginTop: 16, wordBreak: 'break-all' }}>{result}</p> : null}
            </>
          )}
        </div>
      </div>
    </section>
  )
}
