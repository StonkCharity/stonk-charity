import { useEffect, useMemo, useRef, useState } from 'react'
import { useWallet } from '../lib/wallet.tsx'
import { useSite } from '../lib/site.tsx'
import { useData } from '../lib/data.tsx'
import { rpc } from '../lib/rpc.ts'
import { uploadMetadata } from '../lib/upload.ts'
import { defaultWebsite, twitterLink } from '../lib/brand.ts'
import { DASH, fmtUnits, fmtUsdCompact, parseUnits, stonkfunUrl, txUrl } from '../lib/format.ts'
import { pairByMint, routeLine, SOL_MINT, SOL_PAIR, type Pair } from '../lib/pairs.ts'
import type { StonkPricing } from '../../../lib/stonkfun.ts'
import { MIN_CHARITY_BPS } from '../lib/constants.ts'
import { BLANK_REMAINDER, remainderErrors, summaryRows, toLegs, type RemainderState } from '../lib/remainder.ts'
import { tokenHref } from '../lib/router.ts'
import type { Curve, LaunchContext, Prepared, Step } from '../lib/launchFlow.ts'
import { RemainderSplit } from './RemainderSplit.tsx'
import { SplitBar } from './SplitBar.tsx'
import { CharityPicker } from './CharityPicker.tsx'
import { LogoField } from './LogoField.tsx'
import { PairLogo, QuotePicker } from './QuotePicker.tsx'
import { Link } from './Link.tsx'
import { openWalletPicker } from '../lib/picker.ts'

/**
 * Launching a charity token on StonkFun.
 *
 * What is permanent, and shown before any signature: the charity (a Donate.gg config id), its share
 * (at least half), and the split of the rest. They go into the launch's Terms account, written by
 * our program in the same transaction as the launch (or confirmed just before it), and cannot change.
 *
 * The pair: any quote StonkFun lists for LaunchLab (SOL by default), on the standard curve or the
 * "$20K start" one. A dev buy is paid in that quote, from the wallet's own balance of it.
 *
 * Two steps on purpose: CHECK builds the exact transactions, measures them and simulates them, so
 * anything that would fail fails here, before the wallet is asked; then SIGN AND LAUNCH.
 * ⛔ Nothing here narrates build status. A launch that cannot go ahead says why, and what was spent.
 */
type Form = {
  name: string; symbol: string; logo: string; description: string
  website: string; twitter: string
  charityId: string; charityBps: number; devBuy: string; devUnit: 'quote' | 'pct'
  quote: string; curve: Curve
}
const BLANK: Form = {
  name: '', symbol: '', logo: '', description: '', website: '', twitter: '',
  charityId: '', charityBps: 10000, devBuy: '', devUnit: 'quote',
  quote: SOL_MINT, curve: 'standard',
}
const CURVES: { id: Curve; label: string }[] = [{ id: 'standard', label: 'Standard start' }, { id: 'thick', label: '$20K start' }]

/** Pricing for both curves of the chosen pair: a StonkPricing, 'failed', or undefined while reading. */
type Pricings = { quote: string; standard?: StonkPricing | 'failed'; thick?: StonkPricing | 'failed' }

type Flow = typeof import('../lib/launchFlow.ts')
const NOTHING = 'Nothing was signed and nothing left your wallet.'
const bytes = (s: string) => new TextEncoder().encode(s).length

const STEP_COPY: Record<Step, string> = {
  signing: 'Confirm in your wallet',
  register: 'Recording the charity terms',
  launch: 'Creating the token',
  retrying: 'That address was taken. Confirm again for a fresh one',
  done: 'Launched',
}

export function LaunchForm() {
  const { address, publicKey, signTransactions } = useWallet()
  const site = useSite()
  const { refresh, pairs } = useData()
  const [f, setF] = useState<Form>(() => {
    const q = new URLSearchParams(location.search).get('charity') ?? ''
    return { ...BLANK, charityId: /^0x[0-9a-fA-F]{64}$/.test(q) ? q.toLowerCase() : '' }
  })
  const [rem, setRem] = useState<RemainderState>(BLANK_REMAINDER)
  const [payoutTouched, setPayoutTouched] = useState(false)
  const [touched, setTouched] = useState<Set<string>>(new Set())
  const [tried, setTried] = useState(false)

  const [flow, setFlow] = useState<Flow | null>(null)
  const [ctxRaw, setCtx] = useState<LaunchContext | null>(null)
  const [pricings, setPricings] = useState<Pricings | null>(null)
  const [balance, setBalance] = useState<{ key: string; value: bigint | 'reading' | 'failed' } | null>(null)
  const [ctxErr, setCtxErr] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [prepared, setPrepared] = useState<Prepared | null>(null)
  const [result, setResult] = useState<{ mint: string; sigs: string[] } | null>(null)
  const metaCache = useRef<{ key: string; url: string } | null>(null)

  const gateOpen = site.launchOpen

  /* The pair as chosen. ⚠ A pair missing from the list (still loading, or delisted) keeps its mint
     and reads its symbol and decimals from the pricing answer. */
  const pair: Pair = useMemo(() => {
    const p = pairByMint(pairs, f.quote)
    if (p) return p
    const pr = pricings?.quote === f.quote ? (typeof pricings.standard === 'object' ? pricings.standard : typeof pricings.thick === 'object' ? pricings.thick : null) : null
    return pr ? { mint: f.quote, symbol: pr.quote.symbol, name: pr.quote.symbol, category: 'custom', logo: null, decimals: pr.quote.decimals, program: pr.quote.tokenProgram, route: 'convert' } : { ...SOL_PAIR, mint: f.quote }
  }, [pairs, f.quote, pricings])
  const native = f.quote === SOL_MINT
  const sym = pair.symbol

  /* The chain layer and StonkFun's pricing for BOTH curves of the chosen pair, read once the gate
     state (and the lookup table) is known; the context (fees, table) for the chosen curve. */
  const [ctxTry, setCtxTry] = useState(0)
  useEffect(() => {
    if (!site.known) return
    let live = true
    let again: number | undefined
    const retry = () => { again = window.setTimeout(() => setCtxTry((n) => n + 1), 15_000) }
    setCtxErr(null)
    void (async () => {
      try {
        const fl = await import('../lib/launchFlow.ts')
        if (!live) return
        setFlow(fl)
        const [std, thick] = await Promise.allSettled([fl.fetchPricing(f.quote, 'standard'), fl.fetchPricing(f.quote, 'thick')])
        if (!live) return
        const got: Pricings = {
          quote: f.quote,
          standard: std.status === 'fulfilled' ? std.value : 'failed',
          thick: thick.status === 'fulfilled' ? thick.value : 'failed',
        }
        setPricings(got)
        const chosen = got[f.curve]
        if (chosen === 'failed' || !chosen) {
          setCtxErr(`StonkFun pricing for ${f.curve === 'thick' ? 'the $20K start' : 'this pair'} could not be read`)
          retry()
          return
        }
        const c = await fl.loadContext(rpc(), site.lut, chosen, f.curve)
        if (live) { setCtx(c); setCtxErr(null) }
      } catch (e) {
        if (!live) return
        setCtxErr((e as Error)?.message || 'StonkFun pricing could not be read')
        /* ⚠ A blip must not strand the form: read again in 15 s. */
        retry()
      }
    })()
    return () => { live = false; if (again) window.clearTimeout(again) }
  }, [site.known, site.lut, ctxTry, f.quote, f.curve])

  /* ⛔ A context for another pair or curve is no context: figures would be priced in the wrong token. */
  const ctx = ctxRaw && ctxRaw.pricing.quote.mint === f.quote && ctxRaw.curve === f.curve ? ctxRaw : null
  const shownPricing = (c: Curve) => {
    const p = pricings?.quote === f.quote ? pricings[c] : undefined
    return typeof p === 'object' ? p : null
  }
  const curveFailed = (c: Curve) => pricings?.quote === f.quote && pricings[c] === 'failed'

  /* On a token pair, the wallet's balance of the quote: the dev buy cannot spend more. */
  const balKey = publicKey && !native ? `${publicKey.toBase58()}:${f.quote}` : ''
  useEffect(() => {
    if (!balKey || !flow || !publicKey) return
    let live = true
    setBalance({ key: balKey, value: 'reading' })
    void flow.quoteBalance(rpc(), publicKey, f.quote, pair.program)
      .then((v) => { if (live) setBalance({ key: balKey, value: v }) })
      .catch(() => { if (live) setBalance({ key: balKey, value: 'failed' }) })
    return () => { live = false }
  }, [balKey, flow, pair.program, result])
  const balState = balance?.key === balKey ? balance.value : 'reading'
  const held = typeof balState === 'bigint' ? balState : null

  /* The connected wallet fills the first wallet row, once, while it is empty. */
  useEffect(() => {
    if (!address || payoutTouched) return
    setRem((p) => {
      const first = p.recipients[0]
      if (!first || first.kind !== 'wallet' || first.value.trim()) return p
      return { ...p, recipients: [{ ...first, value: address }, ...p.recipients.slice(1)] }
    })
  }, [address, payoutTouched])

  /* ⛔ Any change after a check throws the check away: what is signed must be what was checked. */
  useEffect(() => { setPrepared(null) }, [f, rem, address, ctx?.pricing])

  const set = <K extends keyof Form>(k: K) => (v: Form[K]) => setF((p) => ({ ...p, [k]: v }))
  const blur = (k: string) => () => setTouched((t) => new Set(t).add(k))

  /* ── the dev buy, in the quote or as a share of supply. `lamports` = the quote's base units. ── */
  const qDecimals = ctx?.pricing.quote.decimals ?? pair.decimals
  const dev = useMemo(() => {
    const raw = f.devBuy.trim()
    if (!raw) return { lamports: 0n as bigint | null, tokens: 0n as bigint | null, error: null as string | null }
    let out: { lamports: bigint | null; tokens: bigint | null; error: string | null }
    if (f.devUnit === 'quote') {
      const l = parseUnits(raw, qDecimals)
      if (l === null) return { lamports: null, tokens: null, error: `Enter an amount of ${sym}, or leave it empty` }
      out = { lamports: l, tokens: ctx && flow ? flow.tokensForLamports(ctx, l) : null, error: null }
    } else {
      const p = Number(raw)
      const max = flow?.DEV_BUY_MAX_PERCENT ?? 50
      if (!Number.isFinite(p) || p <= 0 || p > max) return { lamports: null, tokens: null, error: `Enter a share of supply above 0 and up to ${max}%` }
      if (!ctx || !flow) return { lamports: null, tokens: null, error: null }
      const l = flow.lamportsForPercent(ctx, p)
      if (l === null) return { lamports: null, tokens: null, error: 'The curve cannot sell that much in one buy' }
      out = { lamports: l, tokens: flow.tokensForLamports(ctx, l), error: null }
    }
    /* ⛔ On a token pair the buy is paid from the wallet's own balance of that token: never more. */
    if (!native && held !== null && out.lamports !== null && out.lamports > held) {
      return { ...out, error: held === 0n ? `This wallet holds no ${sym}. Leave the dev buy empty, or add ${sym} to the wallet first.` : `This wallet holds ${fmtUnits(held, qDecimals, 4)} ${sym}. The dev buy cannot be more than that.` }
    }
    return out
  }, [f.devBuy, f.devUnit, ctx, flow, qDecimals, sym, native, held])

  const supply = ctx ? BigInt(ctx.pricing.curve.supply) : null
  const decimals = ctx?.pricing.curve.baseDecimals ?? 6

  const errors = useMemo(() => {
    const e: Record<string, string> = {}
    const nb = bytes(f.name.trim())
    if (!nb) e.name = 'Required'
    else if (nb > 32) e.name = '32 characters at most'
    const sym = f.symbol.trim()
    if (!sym) e.symbol = 'Required'
    else if (!/^[A-Za-z0-9]{1,10}$/.test(sym)) e.symbol = '1 to 10 letters or digits'
    if (!f.logo) e.logo = 'Add an image'
    if (f.website.trim() && !/^https:\/\/[^\s"<>]+$/.test(f.website.trim())) e.website = 'Use an https:// link'
    if (f.twitter.trim() && !twitterLink(f.twitter)) e.twitter = 'An X handle or https:// link'
    if (!f.charityId) e.charityId = 'Pick a charity'
    if (f.charityBps < MIN_CHARITY_BPS) e.charityBps = `At least ${MIN_CHARITY_BPS / 100}%`
    if (f.charityBps < 10000) {
      const bad = remainderErrors(rem)
      if (bad) e.split = bad
    }
    if (dev.error) e.devBuy = dev.error
    return e
  }, [f, rem, dev.error])

  const shown = (k: string) => (tried || touched.has(k) ? errors[k] : undefined)
  const valid = Object.keys(errors).length === 0

  async function check() {
    setTried(true)
    setErr(null)
    if (!valid || !gateOpen || !publicKey || !flow || !ctx || dev.lamports === null) return
    try {
      setBusy('Saving the token details')
      const meta = {
        name: f.name.trim(), symbol: f.symbol.trim().toUpperCase(), description: f.description.trim(), image: f.logo,
        website: defaultWebsite(f.website), twitter: twitterLink(f.twitter),
      }
      const key = JSON.stringify(meta)
      const uri = metaCache.current?.key === key ? metaCache.current.url : await uploadMetadata(meta)
      metaCache.current = { key, url: uri }
      setBusy('Building the launch')
      const fresh = await flow.loadContext(rpc(), site.lut, ctx.pricing, ctx.curve).catch(() => ctx)
      const input = {
        payer: publicKey, name: meta.name, symbol: meta.symbol, uri, devBuy: dev.lamports,
        configId: flow.configIdKey(f.charityId), charityBps: f.charityBps,
        legs: f.charityBps < 10000 ? toLegs(rem, f.charityBps) : [],
      }
      const problems = flow.problems(fresh, input)
      if (problems.length) throw new flow.LaunchError(problems.join(' '), 'nothing')
      const p = flow.prepare(fresh, input)
      setBusy('Simulating it')
      const why = await flow.simulateAll(rpc(), fresh, p)
      if (why) throw new flow.LaunchError(why, 'nothing')
      setCtx(fresh)
      setPrepared(p)
    } catch (e) {
      setErr(`${firstLine(e)} ${NOTHING}`)
    } finally {
      setBusy(null)
    }
  }

  async function launch() {
    if (!prepared || !flow || !ctx) return
    setErr(null)
    try {
      const out = await flow.run({
        conn: rpc(), ctx, prepared, signTransactions,
        onStep: (s) => setBusy(STEP_COPY[s]),
      })
      setResult(out)
      setF((p) => ({ ...BLANK, quote: p.quote, curve: p.curve })); setRem(BLANK_REMAINDER); setPayoutTouched(false); setTouched(new Set()); setTried(false); setPrepared(null)
      metaCache.current = null
      refresh()
    } catch (e) {
      const m = firstLine(e)
      setErr(e instanceof flow.LaunchError ? m : `${m} Check your wallet history before trying again.`)
      /* ⚠ A refused or failed attempt keeps the same plan and mint; a resend cannot make a second token. */
    } finally {
      setBusy(null)
    }
  }

  if (result) {
    return (
      <section className="page" id="launch">
        <div className="wrap">
          <div className="panel panel--pad launched">
            <p className="eyebrow" style={{ justifyContent: 'center' }}>Launched</p>
            <div className="kv"><span className="kv__k">Token</span><Link className="kv__v mono" to={tokenHref(result.mint)}>{result.mint}</Link></div>
            <div className="kv"><span className="kv__k">On StonkFun</span><a className="kv__v" href={stonkfunUrl(result.mint)} target="_blank" rel="noreferrer noopener">Open</a></div>
            {result.sigs.map((s, i) => (
              <div className="kv" key={s}><span className="kv__k">{result.sigs.length > 1 ? (i === 0 ? 'Terms transaction' : 'Launch transaction') : 'Transaction'}</span>
                <a className="kv__v" href={txUrl(s)} target="_blank" rel="noreferrer noopener">View on Solscan</a></div>
            ))}
            <p className="launched__note">
              The charity and the split are recorded on chain and cannot be changed. The token appears in the list here within a minute, and on StonkFun once it picks the pool up.
            </p>
            <button className="btn launched__again" onClick={() => setResult(null)}>Launch another</button>
          </div>
        </div>
      </section>
    )
  }

  const tokensLabel = dev.tokens !== null && dev.tokens > 0n && supply
    ? `${fmtUnits(dev.tokens, decimals, 0)} tokens, ${Number(((Number(dev.tokens) / Number(supply)) * 100).toFixed(2))}% of supply`
    : null

  return (
    <section className="page" id="launch">
      <div className="wrap">
        <div className="chead">
          <p className="eyebrow" style={{ justifyContent: 'center' }}>Launch</p>
          <h1 className="chead__h">Launch a charity token</h1>
          <p className="chead__sub">The charity and its share of the fees are written on chain at launch and can never be changed.</p>
        </div>

        {site.known && !gateOpen && (
          <div className="gate" role="status">{site.closed ? 'Launching is closed.' : `Launching opens when $${site.mainSymbol} launches.`}</div>
        )}

        <div className="launch__grid">
          <div className="panel panel--pad">
            <div className="row">
              <div className="field">
                <label className="field__l" htmlFor="name">Token name</label>
                <input id="name" className="input" placeholder="Clean Water Coin" value={f.name}
                  onChange={(e) => set('name')(e.target.value)} onBlur={blur('name')} maxLength={32} />
                {shown('name') && <p className="field__err">{shown('name')}</p>}
              </div>
              <div className="field">
                <label className="field__l" htmlFor="symbol">Ticker</label>
                <input id="symbol" className="input mono" placeholder="WATER" value={f.symbol} autoCapitalize="characters"
                  onChange={(e) => set('symbol')(e.target.value.toUpperCase())} onBlur={blur('symbol')} maxLength={10} />
                {shown('symbol') && <p className="field__err">{shown('symbol')}</p>}
              </div>
            </div>

            <LogoField value={f.logo} onChange={set('logo')} error={shown('logo')} />

            <div className="field">
              <label className="field__l" htmlFor="desc">Description <span className="field__dim">(optional)</span></label>
              <textarea id="desc" className="textarea" placeholder="What this token is for." value={f.description}
                onChange={(e) => set('description')(e.target.value)} maxLength={500} />
            </div>

            <div className="row">
              <div className="field">
                <label className="field__l" htmlFor="site">Website</label>
                <input id="site" className="input" placeholder="https://" value={f.website} inputMode="url"
                  onChange={(e) => set('website')(e.target.value)} onBlur={blur('website')} />
                {shown('website') && <p className="field__err">{shown('website')}</p>}
              </div>
              <div className="field">
                <label className="field__l" htmlFor="tw">X</label>
                <input id="tw" className="input" placeholder="@handle" value={f.twitter}
                  onChange={(e) => set('twitter')(e.target.value)} onBlur={blur('twitter')} />
                {shown('twitter') && <p className="field__err">{shown('twitter')}</p>}
              </div>
            </div>

            <hr className="rule" />

            <QuotePicker pairs={pairs} value={pair}
              onChange={(p) => setF((prev) => (prev.quote === p.mint ? prev : { ...prev, quote: p.mint, devBuy: '' }))} />

            <div className="field">
              <span className="field__l" id="curve-label">Curve</span>
              <div className="curves" role="radiogroup" aria-labelledby="curve-label">
                {CURVES.map((c) => {
                  const p = shownPricing(c.id)
                  const off = curveFailed(c.id)
                  return (
                    <button key={c.id} type="button" role="radio" aria-checked={f.curve === c.id} className="curve" disabled={off}
                      onClick={() => setF((prev) => ({ ...prev, curve: c.id }))}>
                      <span className="curve__name">{c.label}</span>
                      <span className="curve__caps">
                        {off ? `Not offered for ${sym} right now`
                          : p ? `Starts at ${fmtUsdCompact(p.marketCap.startUsd) ?? DASH}, graduates at ${fmtUsdCompact(p.marketCap.graduationUsd) ?? DASH}`
                          : 'Reading StonkFun'}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>

            <hr className="rule" />

            <CharityPicker configId={f.charityId} onChange={(id) => setF((p) => ({ ...p, charityId: id }))} />
            {shown('charityId') && <p className="field__err" style={{ marginTop: -8 }}>{shown('charityId')}</p>}

            <div className="field">
              <label className="field__l" htmlFor="split">Charity share <span className="field__dim">({f.charityBps / 100}%)</span></label>
              <input id="split" type="range" min={MIN_CHARITY_BPS} max={10000} step={100} value={f.charityBps}
                onChange={(e) => set('charityBps')(Number(e.target.value))} aria-valuetext={`${f.charityBps / 100}% to the charity`} />
              <div style={{ marginTop: 10 }}><SplitBar bps={f.charityBps} creatorLabel="the rest" /></div>
              {errors.charityBps && <p className="field__err">{errors.charityBps}</p>}
            </div>

            {f.charityBps < 10000 && (
              <>
                <RemainderSplit value={rem} charityBps={f.charityBps} onChange={(next) => { setPayoutTouched(true); setRem(next) }} />
                {shown('split') && <p className="field__err">{shown('split')}</p>}
              </>
            )}

            <hr className="rule" />

            <div className="field">
              <label className="field__l" htmlFor="devbuy">Dev buy <span className="field__dim">(optional)</span></label>
              <div className="devbuy">
                <input id="devbuy" className="input" inputMode="decimal" placeholder={f.devUnit === 'quote' ? '0.0' : '0'}
                  value={f.devBuy} onChange={(e) => set('devBuy')(e.target.value)} onBlur={blur('devBuy')} />
                <div className="chips" role="group" aria-label="Dev buy unit">
                  <button type="button" className="chip" aria-pressed={f.devUnit === 'quote'} onClick={() => setF((p) => ({ ...p, devUnit: 'quote', devBuy: '' }))}>{sym}</button>
                  <button type="button" className="chip" aria-pressed={f.devUnit === 'pct'} onClick={() => setF((p) => ({ ...p, devUnit: 'pct', devBuy: '' }))}>% of supply</button>
                </div>
              </div>
              <p className="field__h">
                Bought for your wallet in the same transaction as the launch, before anyone else can trade.
                {!native && (!address ? <> It is paid in {sym} from your wallet.</>
                  : held !== null ? <> It is paid in {sym} from this wallet, which holds <strong>{fmtUnits(held, qDecimals, 4)} {sym}</strong>.</>
                  : balState === 'failed' ? <> It is paid in {sym} from this wallet; its {sym} balance could not be read just now.</>
                  : <> It is paid in {sym} from this wallet.</>)}
                {f.devBuy.trim() && !dev.error && dev.lamports !== null && dev.lamports > 0n && (
                  <> <strong>{fmtUnits(dev.lamports, qDecimals, 4)} {sym}</strong>{tokensLabel ? <> for about {tokensLabel}.</> : '.'}</>
                )}
              </p>
              {shown('devBuy') && <p className="field__err">{shown('devBuy')}</p>}
            </div>
          </div>

          <aside className="aside">
            <div className="panel panel--pad">
              <p className="eyebrow" style={{ marginBottom: '0.9rem' }}>What you are signing</p>
              <div className="kv"><span className="kv__k">Paired with</span>
                <span className="kv__v pairtag"><PairLogo pair={pair} className="pairtag__logo plogo" /><span>{sym}</span></span></div>
              <div className="kv"><span className="kv__k">Charity is paid</span><span className="kv__v">{routeLine(pair.route, sym)}</span></div>
              <div className="kv"><span className="kv__k">Curve</span><span className="kv__v">{f.curve === 'thick' ? '$20K start' : 'Standard start'}</span></div>
              <div className="kv"><span className="kv__k">Starting market cap</span>
                <span className="kv__v">{fmtUsdCompact(shownPricing(f.curve)?.marketCap.startUsd ?? null) ?? DASH}</span></div>
              <div className="kv"><span className="kv__k">Graduates at</span>
                <span className="kv__v">{fmtUsdCompact(shownPricing(f.curve)?.marketCap.graduationUsd ?? null) ?? DASH}</span></div>
              <div className="kv kv--loud"><span className="kv__k">Creator fees to the charity</span><span className="kv__v">{f.charityBps / 100}%</span></div>
              <div className="kv"><span className="kv__k">Dev buy</span>
                <span className="kv__v">{dev.lamports === null ? DASH : dev.lamports === 0n ? 'none' : `${fmtUnits(dev.lamports, qDecimals, 4)} ${sym}`}</span></div>
              <div style={{ marginTop: 16 }}><SplitBar bps={f.charityBps} small creatorLabel="the rest" /></div>
              {f.charityBps < 10000 && (
                <div style={{ marginTop: 14 }}>
                  {summaryRows(rem, f.charityBps).map((row) => (
                    <div className="kv" key={row.key}><span className="kv__k">{row.label}</span><span className="kv__v">{row.pct}%</span></div>
                  ))}
                </div>
              )}
              {ctxErr && <p className="field__err" style={{ marginTop: 12 }}>{ctxErr}. The figures above could not be read.</p>}
            </div>

            {prepared && (
              <div className="panel panel--pad preflight">
                <p className="eyebrow" style={{ marginBottom: '0.7rem' }}>Checked</p>
                <div className="kv"><span className="kv__k">Transactions</span>
                  <span className="kv__v">{prepared.mode === 'atomic' ? 'One' : 'Two, sent in order'}</span></div>
                {prepared.sizes.map((s, i) => (
                  <div className="kv" key={i}><span className="kv__k">{prepared.sizes.length > 1 ? (i === 0 ? 'Terms size' : 'Launch size') : 'Size'}</span>
                    <span className="kv__v mono">{s.toLocaleString('en-US')} of 1,232 bytes</span></div>
                ))}
                <div className="kv"><span className="kv__k">Token address</span><span className="kv__v mono">{prepared.mint.publicKey.toBase58().slice(0, 6)}…</span></div>
                <p className="field__h" style={{ marginTop: 10 }}>
                  {prepared.mode === 'atomic'
                    ? 'The charity terms and the token are created together, in one transaction.'
                    : 'The charity terms are recorded first; the token is created only once they are confirmed.'}
                </p>
              </div>
            )}

            {err && <div className="panel panel--pad"><p className="field__err" style={{ margin: 0 }}>{err}</p></div>}

            {!gateOpen ? (
              <button className="btn btn--ink btn--lg" disabled>Launch token</button>
            ) : !address ? (
              <button className="btn btn--ink btn--lg" onClick={openWalletPicker}>Connect a wallet to launch</button>
            ) : !prepared ? (
              <button className="btn btn--ink btn--lg" disabled={!!busy || !ctx} onClick={() => void check()}>
                {busy ?? (ctx ? 'Check launch' : ctxErr ? 'Pricing unavailable' : 'Reading StonkFun')}
              </button>
            ) : (
              <>
                <button className="btn btn--ink btn--lg" disabled={!!busy} onClick={() => void launch()}>{busy ?? 'Sign and launch'}</button>
                {!busy && <button className="btn btn--sm" onClick={() => setPrepared(null)}>Edit</button>}
              </>
            )}
            {tried && !valid && !busy && <p className="field__h" style={{ margin: 0, textAlign: 'center' }}>Fix the fields marked above first.</p>}
          </aside>
        </div>
      </div>
    </section>
  )
}

function firstLine(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  return m.split('\n')[0]!.trim()
}
