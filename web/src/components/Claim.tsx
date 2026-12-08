import { useCallback, useEffect, useMemo, useState } from 'react'
import { useWallet } from '../lib/wallet.tsx'
import { useSession } from '../lib/session.tsx'
import { useData } from '../lib/data.tsx'
import { claim, fetchClaimable, type Claimable } from '../lib/identityApi.ts'
import { walletLegs } from '../lib/launches.ts'
import { walletProblem } from '../lib/remainder.ts'
import { fmtUsd, pct, short, txUrl } from '../lib/format.ts'
import { assetUsd, fmtAmount, launchAsset, SOL_ASSET, unitsUsd, type Asset } from '../lib/money.ts'
import { pairByMint } from '../lib/pairs.ts'
import { openWalletPicker } from '../lib/picker.ts'
import { tokenHref } from '../lib/router.ts'
import { ConnectButtons, ProviderIcon } from './ConnectAccount.tsx'
import { PayNow } from './PayNow.tsx'
import { Link } from './Link.tsx'
import { TokenImage } from './TokenImage.tsx'

/**
 * What you are owed, and where it is.
 *
 * ⛔⛔ TWO DIFFERENT THINGS, KEPT APART. A WALLET share is paid to that wallet's address; anyone can
 * send it (the keeper does as it builds up, and "Pay now" does it at once). An ACCOUNT share (X or
 * GitHub) is held under the account's numeric id, and only signing in with that account proves it is
 * yours; the server then sends it to whichever wallet you name.
 */
export function Claim() {
  return (
    <section className="page">
      <div className="wrap wrap--narrow">
        <div className="chead">
          <p className="eyebrow" style={{ justifyContent: 'center' }}>Claim</p>
          <h1 className="chead__h">Claim fees</h1>
          <p className="chead__sub">Shares a launch gave to your wallet, or to your X or GitHub account.</p>
        </div>
        <WalletShares />
        <AccountClaim />
      </div>
    </section>
  )
}

function WalletShares() {
  const { address } = useWallet()
  const { launches, loading, failed, prices, pairs } = useData()
  const rows = useMemo(() => launches.flatMap((l) => walletLegs(l, address).map((x) => ({ l, a: launchAsset(l, pairs), ...x }))), [launches, address, pairs])
  return (
    <section className="panel panel--pad acctcard">
      <p className="eyebrow" style={{ justifyContent: 'center' }}>Paid to your wallet</p>
      {!address ? (
        <>
          <p className="acctcard__lede">Wallet shares are sent to the wallet a launch named, automatically as they build up. Connect it to see them and to send one now.</p>
          <div className="acctcard__actions"><button className="btn btn--ink" onClick={openWalletPicker}>Connect a wallet</button></div>
        </>
      ) : loading ? (
        <p className="field__h">Reading the chain</p>
      ) : failed && launches.length === 0 ? (
        <p className="field__err">The launch list could not be read just now. It refreshes by itself.</p>
      ) : rows.length === 0 ? (
        <p className="field__h" style={{ textAlign: 'center' }}>No launch here pays {short(address)}.</p>
      ) : (
        <div className="oclaims">
          {rows.map(({ l, a, leg, i }) => {
            const usd = assetUsd(leg.owed, a, prices)
            return (
            <div className="oclaim" key={`${l.mint}:${i}`}>
              <Link className="oclaim__tok" to={tokenHref(l.mint)}>
                <TokenImage uri={l.uri} symbol={l.symbol} className="oclaim__img" />
                <span className="mono">${l.symbol}</span>
              </Link>
              <div className="oclaim__nums">
                <span>{pct(leg.bps)}% of fees</span>
                <span>Owed <b>{fmtAmount(leg.owed, a, 4)}</b>{leg.owed > 0n && usd !== null && <> · {fmtUsd(usd)}</>}</span>
                <span>Paid {fmtAmount(leg.paid, a, 4)}</span>
              </div>
              {leg.owed > 0n && <PayNow mint={l.mint} leg={i} recipient={address} quoteMint={l.quote.mint} />}
            </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

function AccountClaim() {
  const session = useSession()
  const { address } = useWallet()
  const { pairs, solUsd } = useData()
  /* Each claimable row is in ITS launch's quote: decimals from the chain, symbol from the pair list. */
  const assetOf = (c: Claimable): Asset => c.quote.mint === SOL_ASSET.mint ? SOL_ASSET
    : { mint: c.quote.mint, symbol: pairByMint(pairs, c.quote.mint)?.symbol ?? short(c.quote.mint), decimals: c.quote.decimals }
  const usdOfRow = (c: Claimable) => unitsUsd(c.owed, c.quote.decimals, c.quote.mint === SOL_ASSET.mint ? solUsd : c.quoteUsd)
  const [rows, setRows] = useState<Claimable[] | null>(null)
  const [readFailed, setReadFailed] = useState(false)
  const [claiming, setClaiming] = useState(true)
  const [wallet, setWallet] = useState('')
  const [walletTouched, setWalletTouched] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [results, setResults] = useState<Record<string, { ok: boolean; text: string; tx?: string }>>({})

  useEffect(() => { if (address && !walletTouched) setWallet(address) }, [address, walletTouched])

  const load = useCallback(async () => {
    if (session.users.length === 0) { setRows(null); return }
    const r = await fetchClaimable()
    if (!r) { setReadFailed(true); return }
    setReadFailed(false); setRows(r.rows); setClaiming(r.claiming)
  }, [session.users])
  useEffect(() => { void load() }, [load])

  const walletErr = wallet.trim() ? walletProblem(wallet) : null

  async function take(c: Claimable) {
    const key = `${c.mint}:${c.leg}`
    if (!wallet.trim() || walletErr) return
    setBusy(key)
    const r = await claim(c.mint, c.leg, wallet.trim())
    setResults((p) => ({
      ...p,
      [key]: r.ok
        ? { ok: true, text: r.confirmed ? `Sent ${fmtAmount(r.amount, assetOf(c), 4)} to ${short(wallet.trim())}.` : `Sent ${fmtAmount(r.amount, assetOf(c), 4)}; waiting for confirmation.`, tx: r.tx }
        : { ok: false, text: r.error, tx: r.tx },
    }))
    setBusy(null)
    await load()
  }

  if (session.up === false) {
    return (
      <section className="panel panel--pad acctcard" style={{ marginTop: 20 }}>
        <p className="eyebrow" style={{ justifyContent: 'center' }}>Assigned to your account</p>
        <p className="field__err" style={{ textAlign: 'center' }}>Sign-in could not be reached just now. Shares stay owed on chain; try again shortly.</p>
      </section>
    )
  }

  if (session.users.length === 0) {
    return (
      <section className="panel panel--pad acctcard" style={{ marginTop: 20 }}>
        <p className="eyebrow" style={{ justifyContent: 'center' }}>Assigned to your account</p>
        <p className="acctcard__lede">
          A launch can give a share of its fees to an X or GitHub account. It is held on chain under that
          account&rsquo;s id, and only signing in with the account can claim it.
        </p>
        {session.up === null ? null : session.providers.length === 0
          ? <p className="field__h" style={{ textAlign: 'center' }}>Account sign-in is unavailable right now.</p>
          : <div className="acctcard__actions"><ConnectButtons /></div>}
      </section>
    )
  }

  return (
    <section className="panel panel--pad acctcard" style={{ marginTop: 20 }}>
      <p className="eyebrow" style={{ justifyContent: 'center' }}>Assigned to your accounts</p>
      <div className="acctcard__who">
        {session.users.map((u) => <span className="acctchip" key={u.provider}><ProviderIcon provider={u.provider} />{u.handle}</span>)}
        <ConnectButtons />
      </div>
      {session.stub && <p className="field__err">Sign-in is STUBBED on this deployment. Anyone can sign in as anyone.</p>}

      <div className="field" style={{ marginTop: 16 }}>
        <label className="field__l" htmlFor="claim-wallet">Send to this wallet</label>
        <div className="devbuy">
          <input id="claim-wallet" className="input mono" placeholder="Solana address" value={wallet} spellCheck={false}
            onChange={(e) => { setWalletTouched(true); setWallet(e.target.value) }} />
          {!address && <button className="btn btn--sm" onClick={openWalletPicker}>Use my wallet</button>}
        </div>
        {walletErr && <p className="field__err">{walletErr}</p>}
      </div>

      {readFailed && <p className="field__err">What you are owed could not be read just now. Try again shortly.</p>}
      {!readFailed && rows === null && <p className="field__h">Reading the chain</p>}
      {rows?.length === 0 && (
        <p className="field__h" style={{ textAlign: 'center' }}>No launch here pays this account. If somebody names you, it appears here; nothing needs setting up.</p>
      )}
      {!claiming && rows && rows.length > 0 && <p className="field__h">Claiming is paused right now. Your share stays owed to you on chain.</p>}

      {rows && rows.length > 0 && (
        <div className="oclaims">
          {rows.map((c) => {
            const key = `${c.mint}:${c.leg}`
            const res = results[key]
            const a = assetOf(c)
            const usd = c.owed > 0n ? usdOfRow(c) : null
            return (
              <div className="oclaim" key={key}>
                <Link className="oclaim__tok" to={tokenHref(c.mint)}>
                  <TokenImage uri={c.uri} symbol={c.symbol} className="oclaim__img" />
                  <span className="mono">${c.symbol}</span>
                </Link>
                <div className="oclaim__nums">
                  <span><ProviderIcon provider={c.kind} /> @{c.handle} · {pct(c.bps)}% of fees</span>
                  <span>Owed <b>{fmtAmount(c.owed, a, 4)}</b>{usd !== null && <> · {fmtUsd(usd)}</>}</span>
                  <span>Claimed {fmtAmount(c.paid, a, 4)}</span>
                </div>
                <button className="btn btn--ink btn--sm" disabled={!claiming || c.owed === 0n || !wallet.trim() || !!walletErr || busy !== null} onClick={() => void take(c)}>
                  {busy === key ? 'Sending' : c.owed === 0n ? 'Nothing owed' : 'Claim'}
                </button>
                {res && (
                  <p className={res.ok ? 'oclaim__ok' : 'field__err'}>
                    {res.text}{res.tx && <> <a href={txUrl(res.tx)} target="_blank" rel="noreferrer noopener">View tx</a></>}
                  </p>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
