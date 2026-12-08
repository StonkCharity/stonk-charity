/**
 * One keeper pass over every launch with terms, any pair:
 *   1. split new money (permissionless; the keeper only pays fees);
 *   2. the charity's share, once the $10 rule says so (decide.ts):
 *        SOL pair            → donate native SOL;
 *        token donate.gg takes → donate the token itself;
 *        token donate.gg refuses (stocks) → convert to SOL via Jupiter, then donate that SOL;
 *   3. pay wallet legs; 4. burn legs (keeper only, on the token's own pool, chunked to 1%).
 * X/GitHub legs wait for their owner's claim on the site.
 *
 * ⛔ One launch failing never abandons the pass. ⛔ DRY unless `send` is true.
 */
import { PublicKey, type AddressLookupTableAccount, type Connection, type Keypair, type TransactionInstruction } from '@solana/web3.js'
import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { burnIx, convertIx, decodeTerms, donateIx, payWalletIx, payWalletTokenIx, splitIx, termsPda, vaultPda, vaultQuote, vaultWsol, isNative, MIN_CHARITY_BPS, type Terms } from '../../lib/charity.ts'
import { readAllTerms } from '../../lib/read.ts'
import { quoteRoute, type QuoteRoute } from '../../lib/quotes.ts'
import { buyExactIn, decodePool, poolIdFor, quoteBuy, readFeeConfig, ataOf } from '../../lib/launchlab.ts'
import { quoteSolIn, readCpmmFor, swapSolIn } from '../../lib/cpmm.ts'
import { build, priorityFee, sendUntilLanded, simulate } from './send.ts'
import { charityPending, donationDecision } from './decide.ts'
import { convertRoute } from './jupiter.ts'

export const THRESHOLDS = {
  /** SOL pairs, lamports. */
  distribute: 5_000_000n,
  wallet: 10_000_000n,
  burn: 10_000_000n,
  /** Token pairs, USD. */
  splitUsd: 0.25,
  walletUsd: 1,
  burnUsd: 1,
}
const BURN_FLOOR_BPS = 9600n
/** The program refuses a burn over 1% of the pool's quote side; stay just under it. */
const capFor = (reserve: bigint) => reserve / 100n - 1n

export type Action = { mint: string; what: string; status: string; sig?: string; detail?: string; lamports?: string }
type Quote = { decimals: number; route: QuoteRoute; usd: number | null }

/**
 * `waiting`: mint → when its charity share first sat unsent (24 h rule). Mutated; the caller saves it.
 * `solUsd`: SOL price. `quoteUsd(mint)`: USD per whole quote unit for a token pair (null = unread).
 */
export async function runPass(
  conn: Connection,
  keeper: Keypair,
  opts: { send: boolean; log?: (a: Action) => void; only?: string; solUsd?: number | null; quoteUsd?: (mint: string) => Promise<number | null>; waiting?: Record<string, number>; now?: number },
) {
  const waiting = opts.waiting ?? {}
  const now = opts.now ?? Date.now()
  const actions: Action[] = []
  const note = (a: Action) => {
    actions.push(a)
    opts.log?.(a)
  }
  const terms = (await readAllTerms(conn)).filter((t) => !opts.only || t.mint.toBase58() === opts.only)
  const fee = await priorityFee(conn)
  const quotes = new Map<string, Quote>()
  const quoteOf = async (t: Terms): Promise<Quote> => {
    const k = t.quote.mint.toBase58()
    const hit = quotes.get(k)
    if (hit) return hit
    let q: Quote
    if (isNative(t.quote)) q = { decimals: 9, route: 'native', usd: opts.solUsd ?? null }
    else {
      const info = await conn.getAccountInfo(t.quote.mint, 'confirmed')
      if (!info) throw new Error('quote mint unreadable')
      q = { decimals: info.data.readUInt8(44), route: quoteRoute(t.quote.mint, info as never), usd: (await opts.quoteUsd?.(k).catch(() => null)) ?? null }
    }
    quotes.set(k, q)
    return q
  }
  const usdOf = (q: Quote, amount: bigint) => (q.usd === null ? null : (Number(amount) / 10 ** q.decimals) * q.usd)

  for (const t0 of terms) {
    let t = t0
    const mint = t.mint.toBase58()
    try {
      if (t.charityBps < MIN_CHARITY_BPS) continue
      const native = isNative(t.quote)
      const q = await quoteOf(t)
      const vault = vaultPda(t.mint)
      const balAcc = native ? vault : vaultQuote(vault, t.quote)
      const bi = await conn.getAccountInfo(balAcc, 'confirmed')
      const bal = native ? BigInt(bi?.lamports ?? 0) : bi && bi.data.length >= 72 ? bi.data.readBigUInt64LE(64) : 0n
      const held = t.legs.reduce((s, l) => s + l.owed, 0n) + t.charityOwed
      const floor = native ? t.floor : 0n
      const fresh = bal > floor + held ? bal - floor - held : 0n
      const freshUsd = usdOf(q, fresh)
      const doSplit = native ? fresh >= THRESHOLDS.distribute : fresh > 0n && (freshUsd === null ? fresh > 1_000n : freshUsd >= THRESHOLDS.splitUsd)
      const pending = charityPending(t.charityOwed, doSplit ? fresh : 0n, t.charityBps)
      const decision = donationDecision(pending, q.usd, waiting[mint] ?? null, now, q.decimals, native)
      const reread = async () => (t = decodeTerms(termsPda(t.mint), (await conn.getAccountInfo(termsPda(t.mint), 'confirmed'))!.data as Buffer))

      if (q.route !== 'convert') {
        // SOL, or a token donate.gg takes as is: split (+ donate) in one transaction
        const src = native ? 'native' : 'quote'
        const doDonate = decision.send
        if (doSplit || doDonate) {
          const ixs = [...(doSplit ? [splitIx({ mint: t.mint, quote: t.quote })] : []), ...(doDonate ? [donateIx({ payer: keeper.publicKey, mint: t.mint, configId: t.configId, source: src, quote: t.quote })] : [])]
          const what = doSplit && doDonate ? 'split + donate' : doSplit ? `split (charity share held: ${decision.why})` : 'donate'
          let r = await act(conn, keeper, ixs, { cu: doDonate ? 180_000 : 40_000, fee, send: opts.send })
          note({ mint, what, lamports: (doSplit ? fresh : t.charityOwed).toString(), ...(doDonate ? { detail: decision.why } : {}), ...r })
          let donated = doDonate && (r.status === 'landed' || (!opts.send && r.status === 'dry'))
          if (r.status === 'refused in simulation' && doSplit && doDonate) {
            donated = false
            r = await act(conn, keeper, [splitIx({ mint: t.mint, quote: t.quote })], { cu: 40_000, fee, send: opts.send })
            note({ mint, what: 'split alone (donation refused)', lamports: fresh.toString(), ...r })
          }
          if (donated) delete waiting[mint]
          else if (pending > 0n && waiting[mint] === undefined) waiting[mint] = now
          if (opts.send && r.status !== 'landed') continue
        } else if (pending > 0n && waiting[mint] === undefined) waiting[mint] = now
      } else {
        // a token donate.gg refuses: split, convert the charity's share to SOL, donate that SOL
        if (doSplit) {
          const r = await act(conn, keeper, [splitIx({ mint: t.mint, quote: t.quote })], { cu: 40_000, fee, send: opts.send })
          note({ mint, what: `split (${decision.send ? 'converting' : `charity share held: ${decision.why}`})`, lamports: fresh.toString(), ...r })
          if (opts.send && r.status !== 'landed') continue
          if (opts.send) await reread()
        }
        if (decision.send && t.charityOwed > 0n) {
          // shared-accounts route first; some routes refuse it (Jupiter 6022), then once without
          let r: Omit<Action, 'mint' | 'what'> = { status: 'skipped' }
          for (const shared of [true, false]) {
            const route = await convertRoute(conn, { vault, vaultWsol: vaultWsol(vault), quoteMint: t.quote.mint, amount: t.charityOwed, shared, payer: keeper.publicKey })
            const ixs = [
              createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, vaultWsol(vault), vault, NATIVE_MINT, TOKEN_PROGRAM_ID),
              ...route.setup,
              convertIx({ keeper: keeper.publicKey, mint: t.mint, quote: t.quote, amountIn: t.charityOwed, minOut: route.minOut, swap: route.swap }),
            ]
            r = await act(conn, keeper, ixs, { cu: 800_000, fee, send: opts.send, luts: route.luts })
            note({ mint, what: 'convert to SOL', lamports: t.charityOwed.toString(), detail: `${decision.why}; ${shared ? 'shared' : 'plain'} route ${route.labels}, Jupiter quotes ${Number(route.outAmount) / 1e9} SOL, floor ${Number(route.minOut) / 1e9}${r.detail ? '; ' + r.detail : ''}`, ...r })
            if (r.status !== 'refused in simulation') break
          }
          if (opts.send && r.status === 'landed') await reread()
        } else if (pending > 0n && waiting[mint] === undefined) waiting[mint] = now
        if (t.charitySolOwed > 0n) {
          const r = await act(conn, keeper, [donateIx({ payer: keeper.publicKey, mint: t.mint, configId: t.configId, source: 'converted', quote: t.quote })], { cu: 180_000, fee, send: opts.send })
          note({ mint, what: 'donate converted SOL', lamports: t.charitySolOwed.toString(), ...r })
          if (r.status === 'landed') delete waiting[mint]
        }
      }

      // legs, from what the chain now says is owed
      if (opts.send) await reread()
      else if (doSplit) t = { ...t, legs: t.legs.map((l) => ({ ...l, owed: l.owed + (fresh * BigInt(l.bps)) / 10_000n })) }
      for (let leg = 0; leg < t.legs.length; leg++) {
        const l = t.legs[leg]
        const enough = (lamports: bigint, usd: number) => (native ? l.owed >= lamports : (usdOf(q, l.owed) ?? 0) >= usd)
        if (l.kind === 'wallet' && l.owed > 0n && enough(THRESHOLDS.wallet, THRESHOLDS.walletUsd)) {
          const ixs = native
            ? [payWalletIx({ mint: t.mint, leg, recipient: l.wallet! })]
            : [
                createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, getAssociatedTokenAddressSync(t.quote.mint, l.wallet!, true, t.quote.program), l.wallet!, t.quote.mint, t.quote.program),
                payWalletTokenIx({ mint: t.mint, leg, recipient: l.wallet!, quote: t.quote }),
              ]
          const r = await act(conn, keeper, ixs, { cu: 60_000, fee, send: opts.send })
          note({ mint, what: `pay wallet leg ${leg}`, lamports: l.owed.toString(), ...r })
        }
        if (l.kind === 'burn' && l.owed > 0n && enough(THRESHOLDS.burn, THRESHOLDS.burnUsd)) {
          const plan = await burnPlan(conn, keeper, t, leg, l.owed)
          if (!plan) {
            note({ mint, what: `burn leg ${leg}`, status: 'skipped', detail: 'no pool to buy on right now' })
            continue
          }
          const r = await act(conn, keeper, plan, { cu: 300_000, fee, send: opts.send })
          note({ mint, what: `burn leg ${leg}`, lamports: l.owed.toString(), ...r })
        }
      }
    } catch (e) {
      note({ mint, what: 'pass', status: 'error', detail: String((e as Error)?.message ?? e).slice(0, 300) })
    }
  }
  return actions
}

async function burnPlan(conn: Connection, keeper: Keypair, t: Terms, leg: number, owed: bigint): Promise<TransactionInstruction[] | null> {
  const vault = vaultPda(t.mint)
  const native = isNative(t.quote)
  const prep = [createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ataOf(vault, t.mint, TOKEN_2022_PROGRAM_ID), vault, t.mint, TOKEN_2022_PROGRAM_ID)]
  if (native) prep.push(createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, vaultWsol(vault), vault, NATIVE_MINT, TOKEN_PROGRAM_ID))
  const poolId = poolIdFor(t.mint, t.quote.mint)
  const info = await conn.getAccountInfo(poolId, 'confirmed')
  if (!info) return null
  const view = decodePool(poolId, info.data as Buffer)
  if (view.status === 0) {
    const amount = owed < capFor(view.virtualB + view.realB) ? owed : capFor(view.virtualB + view.realB)
    if (amount <= 0n) return null
    const fees = await readFeeConfig(conn, view)
    const out = quoteBuy(view, fees, amount)
    if (!out || out <= 0n) return null
    const minOut = (out * BURN_FLOOR_BPS) / 10_000n
    return [...prep, burnIx({ keeper: keeper.publicKey, mint: t.mint, leg, amountIn: amount, swap: buyExactIn(vault, view, amount, minOut), quote: t.quote })]
  }
  const cp = await readCpmmFor(conn, t.mint, t.quote.mint)
  if (!cp) return null
  const reserve = cp.mintA.equals(t.quote.mint) ? cp.reserveA : cp.reserveB
  const amount = owed < capFor(reserve) ? owed : capFor(reserve)
  if (amount <= 0n) return null
  const out = quoteSolIn(cp, amount, t.quote.mint)
  if (out <= 0n) return null
  const minOut = (out * BURN_FLOOR_BPS) / 10_000n
  return [...prep, burnIx({ keeper: keeper.publicKey, mint: t.mint, leg, amountIn: amount, swap: swapSolIn(vault, cp, amount, minOut, t.quote.mint), quote: t.quote })]
}

/** Simulate, then (armed) send until the chain answers. */
async function act(conn: Connection, keeper: Keypair, ixs: TransactionInstruction[], o: { cu: number; fee: number; send: boolean; luts?: AddressLookupTableAccount[] }): Promise<Omit<Action, 'mint' | 'what'>> {
  const { tx, lastValidBlockHeight } = await build(conn, keeper, ixs, { cu: o.cu, microLamports: o.fee, luts: o.luts })
  const sim = await simulate(conn, tx)
  if (!sim.ok) return { status: 'refused in simulation', detail: `${JSON.stringify(sim.err)} ${sim.logs.filter((l) => /Error|failed/.test(l)).slice(-2).join(' | ')}`.slice(0, 400) }
  if (!o.send) return { status: 'dry', detail: `simulated OK, ${sim.units} CU` }
  const r = await sendUntilLanded(conn, tx, lastValidBlockHeight)
  return { status: r.status, sig: r.sig, ...(r.err ? { detail: JSON.stringify(r.err) } : {}) }
}

export const _test = { burnPlan }
export { PublicKey }
