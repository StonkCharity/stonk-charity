/**
 * The launch, from a filled form to a token on StonkFun. Loaded only by the launch form (it pulls in
 * the Raydium SDK).
 *
 * The order, and why each step is where it is:
 *
 *   1. CONTEXT: StonkFun's pricing for the chosen quote and curve (/api/pricing), LaunchLab's fee
 *      config and our lookup table, all read. Nothing is assumed. ⚠ The table holds SOL-pair accounts
 *      only, so a token-pair launch is larger and more often goes as two transactions.
 *   2. PREPARE: one mint keypair per prepared launch, the plan, the compiled transactions (their
 *      sizes and the mode: one atomic transaction when it fits, else two), and a simulation of the
 *      first. ⛔ Anything that fails here fails BEFORE the wallet is asked: nothing signed, nothing spent.
 *   3. SIGN: every transaction in one wallet prompt when the wallet can, else one after another.
 *      The transactions arrive signed by the mint; the mint signs again after the wallet in case the
 *      wallet re-encoded the message (deterministic, so an unchanged message gets the same bytes).
 *   4. SEND IN ORDER through /api/rpc. ⛔⛔ In 'two' mode the launch is sent only after the register
 *      has CONFIRMED: a pool whose creator is our vault with no terms would earn fees nobody can split.
 *      If the launch is refused with "already in use" (a stranger pre-funded the mint address), it is
 *      retried ONCE on a fresh mint: a new plan, both transactions, a new signature.
 *   ⛔ A resend of the same plan reuses the same mint, so a retry can never make a second token.
 */
import { Keypair, PublicKey, type AddressLookupTableAccount, type Connection, type VersionedTransaction } from '@solana/web3.js'
import { getAssociatedTokenAddressSync } from '@solana/spl-token'
import { compileLaunch, devBuyForPercent, freshView, launchProblems, planCharityLaunch, type LaunchPlan } from '../../../lib/launch.ts'
import { quoteBuy, readFeeConfig, type FeeConfig } from '../../../lib/launchlab.ts'
import { termsPda, vaultPda, type Leg } from '../../../lib/charity.ts'
import type { StonkPricing } from '../../../lib/stonkfun.ts'
import { Refused, logsOf, sendAndConfirm } from './rpc.ts'

export type Curve = 'standard' | 'thick'
export type LaunchContext = { pricing: StonkPricing; curve: Curve; fees: FeeConfig; luts: AddressLookupTableAccount[] }

export type LaunchInput = {
  payer: PublicKey
  name: string
  symbol: string
  uri: string
  /** In the QUOTE's base units (lamports on SOL), paid from the launcher's own balance of it. */
  devBuy: bigint
  configId: PublicKey
  charityBps: number
  legs: Leg[]
}

export type Prepared = {
  input: LaunchInput
  mint: Keypair
  plan: LaunchPlan
  mode: 'atomic' | 'two'
  sizes: number[]
  /** Tokens the dev buy is quoted to receive, base units, or null with no dev buy. */
  devBuyTokens: bigint | null
}

/** What was spent when a launch stopped, said plainly to the person. */
export type Spent = 'nothing' | 'fees' | 'unknown'
export class LaunchError extends Error {
  spent: Spent
  sig?: string
  constructor(message: string, spent: Spent, sig?: string) {
    super(message)
    this.spent = spent
    this.sig = sig
  }
}

/** StonkFun's pricing for one quote and curve. ⛔ An answer for another quote than asked is refused. */
export async function fetchPricing(quote: string, curve: Curve): Promise<StonkPricing> {
  const r = await fetch(`/api/pricing?quote=${encodeURIComponent(quote)}&curve=${curve}`, { cache: 'no-store' })
  const b = await r.json().catch(() => null)
  if (!r.ok || !b?.ok || !b.pricing) throw new Error(b?.error ?? 'StonkFun pricing could not be read')
  const p = b.pricing as StonkPricing
  if (p.quote?.mint !== quote) throw new Error('StonkFun answered for a different pair')
  return p
}

export async function loadContext(conn: Connection, lut: string, p: StonkPricing, curve: Curve): Promise<LaunchContext> {
  const fees = await readFeeConfig(conn, { configId: new PublicKey(p.curve.configId), platformId: new PublicKey(p.platform.standard) })
  const luts: AddressLookupTableAccount[] = []
  if (lut) {
    const t = await conn.getAddressLookupTable(new PublicKey(lut))
    /* ⚠ A configured table that does not read is not "no table": the launch might not fit without it. */
    if (!t.value) throw new Error('The launch lookup table could not be read.')
    luts.push(t.value)
  }
  return { pricing: p, curve, fees, luts }
}

/** A fresh pool's view, for quoting before any mint exists (any key works for the curve maths). */
export function previewView(pricing: StonkPricing) {
  const k = PublicKey.default
  return freshView(pricing, k, vaultPda(k))
}

/** Quote base units for a dev buy of `percent` of supply, or null when the curve cannot sell that much. */
export function lamportsForPercent(ctx: Pick<LaunchContext, 'pricing' | 'fees'>, percent: number): bigint | null {
  return devBuyForPercent(previewView(ctx.pricing), ctx.fees, percent)
}

/** Tokens (base units) `lamports` (quote base units) buys on a fresh pool, or null. */
export function tokensForLamports(ctx: Pick<LaunchContext, 'pricing' | 'fees'>, lamports: bigint): bigint | null {
  if (lamports <= 0n) return 0n
  return quoteBuy(previewView(ctx.pricing), ctx.fees, lamports)
}

export function problems(ctx: LaunchContext | null, i: Omit<LaunchInput, 'payer' | 'devBuy' | 'configId' | 'uri'> & { uri?: string }): string[] {
  return launchProblems({ ...i, pricing: ctx?.pricing ?? null })
}

const DUMMY_BLOCKHASH = PublicKey.default.toBase58()

/** Plan and compile (sizes and mode) with a placeholder blockhash. Throws a LaunchError (nothing spent). */
export function prepare(ctx: LaunchContext, input: LaunchInput, mint = Keypair.generate()): Prepared {
  try {
    const plan = planCharityLaunch({ ...input, pricing: ctx.pricing, curve: ctx.curve }, mint, ctx.fees)
    const c = compileLaunch(plan, input.payer, mint, DUMMY_BLOCKHASH, ctx.luts)
    return { input, mint, plan, mode: c.mode, sizes: c.sizes, devBuyTokens: plan.devBuyTokens }
  } catch (e) {
    throw new LaunchError((e as Error)?.message || 'The launch could not be built.', 'nothing')
  }
}

const firstLine = (s: string) => s.split('\n')[0]!.replace(/^Error:\s*/, '')
const explainLogs = (logs: string[], quoteSymbol = 'SOL') => {
  const l = logs.join('\n')
  if (/insufficient lamports|insufficient funds|0x1\b/i.test(l)) {
    return quoteSymbol === 'SOL'
      ? 'This wallet does not hold enough SOL for the launch, the dev buy and the fees.'
      : `This wallet does not hold enough ${quoteSymbol} for the dev buy, or enough SOL for the launch and the fees.`
  }
  if (/already in use/i.test(l)) return 'That token address is already taken.'
  const err = logs.find((x) => /Error Message:|failed:/i.test(x))
  return err ? firstLine(err.replace(/^Program log: /, '')) : null
}

/**
 * Simulate every transaction from the payer's address (signatures not checked). null = they would
 * run. ⚠ In 'two' mode the launch is simulated on its own; it does not read the terms, so that is
 * the same answer it would get after them (and it catches a dev buy the wallet cannot afford).
 */
export async function simulateAll(conn: Connection, ctx: LaunchContext, p: Prepared): Promise<string | null> {
  const { blockhash } = await conn.getLatestBlockhash('confirmed')
  const c = compileLaunch(p.plan, p.input.payer, p.mint, blockhash, ctx.luts)
  for (let i = 0; i < c.txs.length; i++) {
    const sim = await conn.simulateTransaction(c.txs[i]!, { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' })
    if (sim.value.err) {
      const what = c.txs.length > 1 ? (i === 0 ? 'The terms transaction' : 'The launch transaction') : 'The launch'
      return `${what} would fail: ${explainLogs(sim.value.logs ?? [], ctx.pricing.quote.symbol) ?? JSON.stringify(sim.value.err)}`
    }
  }
  return null
}

export type Step = 'signing' | 'register' | 'launch' | 'retrying' | 'done'

const alreadyInUse = (e: unknown, logs: string[] = []) =>
  /already in use/i.test(`${(e as Error)?.message ?? ''}\n${logs.join('\n')}\n${logsOf(e).join('\n')}`)

/** Sign (one prompt when possible) and keep the mint's signature. */
async function signAll(conn: Connection, ctx: LaunchContext, p: Prepared, signTransactions: (t: VersionedTransaction[]) => Promise<VersionedTransaction[]>) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
  const c = compileLaunch(p.plan, p.input.payer, p.mint, blockhash, ctx.luts)
  let signed: VersionedTransaction[]
  try {
    signed = await signTransactions(c.txs)
  } catch (e) {
    throw new LaunchError(/reject|denied|declined|cancel/i.test(String((e as Error)?.message)) || (e as { code?: number })?.code === 4001
      ? 'You cancelled in your wallet. Nothing was signed and nothing left your wallet.'
      : `The wallet did not sign: ${firstLine(String((e as Error)?.message ?? e))}. Nothing left your wallet.`, 'nothing')
  }
  if (signed.length !== c.txs.length) throw new LaunchError('The wallet returned the wrong number of transactions. Nothing was sent.', 'nothing')
  for (const tx of signed) {
    tx.sign([p.mint])
    if (tx.serialize().length > 1232) throw new LaunchError('The wallet made the transaction too large to send. Nothing was sent.', 'nothing')
  }
  return { signed, lastValidBlockHeight, mode: c.mode }
}

async function sendOne(conn: Connection, raw: Uint8Array, lvbh: number, spentSoFar: Spent) {
  try {
    return await sendAndConfirm(conn, raw, lvbh)
  } catch (e) {
    if (e instanceof Refused) return { state: 'refused' as const, err: e }
    throw new LaunchError(`The RPC did not answer: ${firstLine(String((e as Error)?.message ?? e))}.`, spentSoFar === 'nothing' ? 'unknown' : spentSoFar)
  }
}

/**
 * Sign and send. Resolves with the mint that launched. Every failure is a LaunchError that says
 * what was spent.
 */
export async function run(o: {
  conn: Connection
  ctx: LaunchContext
  prepared: Prepared
  signTransactions: (t: VersionedTransaction[]) => Promise<VersionedTransaction[]>
  onStep: (s: Step, detail?: string) => void
}): Promise<{ mint: string; sigs: string[] }> {
  const { conn, ctx } = o
  let p = o.prepared
  let retried = false
  for (;;) {
    /* ⛔ A resend of the same plan resumes rather than collides: if this mint already launched, it is
       done; if only its terms landed (two mode), the terms are not sent again. A read that fails
       here stops the launch: guessing would mean sending blind. */
    const [termsInfo, mintInfo] = await conn.getMultipleAccountsInfo([termsPda(p.mint.publicKey), p.mint.publicKey], 'confirmed').catch(() => {
      throw new LaunchError('The chain could not be read just now. Nothing was signed and nothing left your wallet.', 'nothing')
    })
    if (termsInfo && mintInfo) { o.onStep('done'); return { mint: p.mint.publicKey.toBase58(), sigs: [] } }
    const termsDone = !!termsInfo

    o.onStep(retried ? 'retrying' : 'signing')
    const { signed, lastValidBlockHeight, mode } = await signAll(conn, ctx, p, o.signTransactions)
    const sigs: string[] = []
    if (termsDone && mode !== 'two') throw new LaunchError('This launch is in an unexpected state. Nothing was sent.', 'nothing')

    // 1. the register (or the whole launch, atomic), unless its terms already landed
    o.onStep(mode === 'atomic' ? 'launch' : 'register')
    const a = termsDone ? ({ state: 'confirmed', sig: '' } as const) : await sendOne(conn, signed[0]!.serialize(), lastValidBlockHeight, 'nothing')
    if (a.state === 'refused') {
      const why = explainLogs(a.err.logs, ctx.pricing.quote.symbol) ?? firstLine(a.err.message)
      throw new LaunchError(`The network refused the ${mode === 'atomic' ? 'launch' : 'first transaction'} before it ran: ${why} Nothing left your wallet.`, 'nothing')
    }
    if (a.state === 'failed') throw new LaunchError(`The ${mode === 'atomic' ? 'launch' : 'first transaction'} failed on chain: ${explainLogs(a.logs, ctx.pricing.quote.symbol) ?? 'see the transaction'}. Only the network fee was spent.`, 'fees', a.sig)
    if (a.state === 'expired') throw new LaunchError('The transaction expired without landing. Nothing left your wallet. You can try again.', 'nothing', a.sig)
    if (a.state === 'unknown') throw new LaunchError('The transaction was sent but could not be confirmed. Check your wallet history before trying again.', 'unknown', a.sig)
    if (a.sig) sigs.push(a.sig)
    if (mode === 'atomic') { o.onStep('done'); return { mint: p.mint.publicKey.toBase58(), sigs } }

    // 2. the launch itself, only now that the terms are confirmed
    o.onStep('launch')
    const b = await sendOne(conn, signed[1]!.serialize(), lastValidBlockHeight, 'fees')
    const blocked = (b.state === 'refused' && alreadyInUse(b.err, b.err.logs)) || (b.state === 'failed' && alreadyInUse(null, b.logs))
    if (blocked && !retried) {
      /* ⛔ Someone pre-funded the mint address. ONE retry, on a fresh mint: new terms and a new launch. */
      retried = true
      p = prepare(ctx, p.input, Keypair.generate())
      continue
    }
    const kept = 'The charity terms were recorded, but the token was not created. The network fees and the deposit for the terms were spent; the dev buy was not.'
    if (b.state === 'refused') throw new LaunchError(`${kept} Reason: ${explainLogs(b.err.logs, ctx.pricing.quote.symbol) ?? firstLine(b.err.message)}`, 'fees')
    if (b.state === 'failed') throw new LaunchError(`${kept} Reason: ${explainLogs(b.logs, ctx.pricing.quote.symbol) ?? 'see the transaction'}`, 'fees', b.sig)
    if (b.state === 'expired') throw new LaunchError(`${kept} The launch transaction expired without landing.`, 'fees', b.sig)
    if (b.state === 'unknown') throw new LaunchError('The launch was sent but could not be confirmed. Check your wallet history before trying again.', 'unknown', b.sig)
    sigs.push(b.sig)
    o.onStep('done')
    return { mint: p.mint.publicKey.toBase58(), sigs }
  }
}

/**
 * What the dev buy can spend: on a token pair, the wallet's balance in its token account for the
 * quote (the account the buy pays from; Token-2022 aware via `program`). No account is a real 0.
 * ⛔ A failed read throws: it is never 0.
 */
export async function quoteBalance(conn: Connection, owner: PublicKey, quoteMint: string, program: string): Promise<bigint> {
  const ata = getAssociatedTokenAddressSync(new PublicKey(quoteMint), owner, true, new PublicKey(program))
  const info = await conn.getAccountInfo(ata, 'confirmed')
  if (!info) return 0n
  if (info.owner.toBase58() !== program || info.data.length < 72) throw new Error('unexpected token account')
  return new DataView(info.data.buffer, info.data.byteOffset, info.data.byteLength).getBigUint64(64, true)
}

export { configIdKey } from '../../../lib/charity.ts'
export { DEV_BUY_MAX_PERCENT } from '../../../lib/launch.ts'
