import { PublicKey } from '@solana/web3.js'
import type { Leg } from '../../../lib/charity.ts'
import type { Identity } from './identityApi.ts'

/**
 * What happens to the fees the charity does not take.
 *
 * A creator is choosing something PERMANENT: the charity, its share and this split are written into
 * the launch's Terms account and can never change. So percentages appear twice: as a share of the
 * remainder, which is what the creator types, and as a share of the WHOLE fee, which is what happens.
 *
 * ⭐ A list of recipients (wallets, X accounts, GitHub accounts) plus a burn toggle, up to five legs
 * in all, burn included (the program's MAX_LEGS).
 *
 * ⚠ The arithmetic lives here, not in the .tsx, so it runs under `node --experimental-strip-types`.
 */
export type RecipientKind = 'wallet' | 'x' | 'github'

export type Recipient = {
  /** ⚠ A stable local key: index-keyed rows lose focus and swap values when one is removed. */
  id: string
  kind: RecipientKind
  /** An address, or a handle. Display text only for account kinds: see `resolved`. */
  value: string
  /**
   * ⛔⛔ THE RESOLVED ACCOUNT, AND THE ONLY THING WRITTEN ON CHAIN for X/GitHub: its NUMERIC id.
   * A handle can be released and re-registered; an id cannot.
   */
  resolved: Identity | null
  /** Basis points OF THE REMAINDER. */
  bps: number
}

export type RemainderState = { burn: { on: boolean; bps: number }; recipients: Recipient[] }

export const MAX_LEGS = 5

export const newId = () => Math.random().toString(36).slice(2, 9)

export const BLANK_REMAINDER: RemainderState = {
  burn: { on: false, bps: 0 },
  recipients: [{ id: newId(), kind: 'wallet', value: '', resolved: null, bps: 10000 }],
}

export const KIND_LABEL: Record<RecipientKind, string> = { wallet: 'Wallet', x: 'X', github: 'GitHub' }

/** ⚠ Only ever the leading `@` and a pasted profile URL. A handle is otherwise character-exact. */
export const normaliseHandle = (h: string) =>
  h.trim()
    .replace(/^@/, '')
    .replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, '')
    .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
    .replace(/\/.*$/, '')

/**
 * Whether `s` is an ordinary Solana wallet address.
 *
 * ⛔ An OFF-CURVE address (a program-derived address) cannot sign, so SOL paid to it can never be
 * moved again by anybody. The API refuses those for claims; the form refuses them as payees.
 */
export function walletProblem(s: string): string | null {
  const t = s.trim()
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(t)) return 'Every wallet needs a valid Solana address'
  let k: PublicKey
  try { k = new PublicKey(t) } catch { return 'Every wallet needs a valid Solana address' }
  if (!PublicKey.isOnCurve(k.toBytes())) return 'Use an ordinary wallet address, not a program address'
  return null
}

export function remainderTotalBps(r: RemainderState): number {
  return (r.burn.on ? r.burn.bps : 0) + r.recipients.reduce((n, x) => n + (x.bps || 0), 0)
}

/** ⛔ The program's own rules, checked here so a creator finds out in the form, not in a failed transaction. */
export function remainderErrors(r: RemainderState): string | null {
  const legs = (r.burn.on ? 1 : 0) + r.recipients.length
  if (legs === 0) return 'Choose at least one thing to do with the rest'
  if (legs > MAX_LEGS) return `At most ${MAX_LEGS} recipients, burn included`
  if (r.burn.on && !r.burn.bps) return 'Buyback and burn needs a share above zero'
  if (r.recipients.some((x) => !x.bps)) return 'Every recipient needs a share above zero'
  const total = remainderTotalBps(r)
  if (total !== 10000) return `These add up to ${(total / 100).toFixed(total % 100 === 0 ? 0 : 1)}%. They have to make exactly 100%`
  for (const x of r.recipients) {
    if (x.kind === 'wallet') {
      const p = walletProblem(x.value)
      if (p) return p
    }
    if (x.kind !== 'wallet' && !x.resolved) return 'Find each account first: the launch records its id, not its name'
  }
  const accounts = r.recipients.filter((x) => x.kind !== 'wallet' && x.resolved).map((x) => `${x.resolved!.provider}:${x.resolved!.id}`)
  if (new Set(accounts).size !== accounts.length) return 'That account is already in the list'
  const wallets = r.recipients.filter((x) => x.kind === 'wallet').map((x) => x.value.trim())
  if (new Set(wallets).size !== wallets.length) return 'That wallet is already in the list'
  return null
}

/**
 * The form's shape turned into the program's legs, in basis points of the WHOLE fee.
 *
 * ⛔⛔ The program requires charityBps + Σ leg.bps = 10,000 exactly. Shares are whole percents of a
 * remainder that is a whole percent of the fee, so each converts exactly; any rounding left over
 * (never expected) goes to the last leg so the sum is exact regardless.
 */
export function toLegs(r: RemainderState, charityBps: number): Leg[] {
  const rest = 10000 - charityBps
  if (rest <= 0) return []
  const raw: { kind: Leg['kind']; share: number; wallet?: PublicKey; id?: bigint }[] = [
    ...(r.burn.on ? [{ kind: 'burn' as const, share: r.burn.bps }] : []),
    ...r.recipients.map((x) =>
      x.kind === 'wallet'
        ? { kind: 'wallet' as const, share: x.bps, wallet: new PublicKey(x.value.trim()) }
        : { kind: x.kind, share: x.bps, id: BigInt(x.resolved!.id) },
    ),
  ]
  const legs: Leg[] = raw.map((l) => ({ kind: l.kind, bps: Math.floor((l.share * rest) / 10000), ...(l.wallet ? { wallet: l.wallet } : {}), ...(l.id !== undefined ? { id: l.id } : {}) }))
  const drift = rest - legs.reduce((n, l) => n + l.bps, 0)
  if (legs.length && drift) legs[legs.length - 1]!.bps += drift
  return legs
}

/** The same allocation for DISPLAY, tolerating an unfinished row (it never assumes `resolved`). */
export function summaryRows(r: RemainderState, charityBps: number) {
  const remainderPct = (10000 - charityBps) / 100
  const pctOfAll = (bps: number) => {
    const n = (bps / 10000) * remainderPct
    return n % 1 === 0 ? n : Number(n.toFixed(1))
  }
  const rows: { key: string; label: string; pct: number }[] = []
  if (r.burn.on) rows.push({ key: 'burn', label: 'Bought back and burned', pct: pctOfAll(r.burn.bps) })
  for (const x of r.recipients) {
    const v = x.value.trim()
    const label = x.kind === 'wallet'
      ? `To ${v ? `${v.slice(0, 4)}…${v.slice(-4)}` : 'a wallet'}`
      : `To @${x.resolved?.handle ?? (normaliseHandle(x.value) || '…')}`
    rows.push({ key: x.id, label, pct: pctOfAll(x.bps) })
  }
  return rows
}

const legKeysOf = (r: RemainderState) => [...(r.burn.on ? ['burn'] : []), ...r.recipients.map((x) => x.id)]

/** ⛔ Every OTHER leg has to keep at least one point. */
export const maxSharePct = (r: RemainderState) => 100 - (legKeysOf(r).length - 1)

/** Even split in whole percent, applied on every add, remove or toggle. */
export function rebalance(next: RemainderState): RemainderState {
  const legs = (next.burn.on ? 1 : 0) + next.recipients.length
  if (legs === 0) return next
  const each = Math.floor(100 / legs)
  const first = 100 - each * (legs - 1)
  let i = 0
  const take = () => (i++ === 0 ? first : each) * 100
  return {
    burn: next.burn.on ? { on: true, bps: take() } : { on: false, bps: 0 },
    recipients: next.recipients.map((x) => ({ ...x, bps: take() })),
  }
}

/**
 * ⛔⛔ THE SHARES ALWAYS MAKE EXACTLY 100. TYPING CANNOT BREAK THAT: raising one leg lowers the others
 * in proportion, in whole percent, with every other leg kept at one point or more.
 */
export function withShare(r: RemainderState, key: string, typed: number): RemainderState {
  const legKeys = legKeysOf(r)
  if (legKeys.length <= 1) return r
  const p = Math.max(1, Math.min(maxSharePct(r), Math.round(typed) || 1))
  const others = legKeys.filter((k) => k !== key)
  const bpsOfKey = (k: string) => (k === 'burn' ? r.burn.bps : r.recipients.find((x) => x.id === k)!.bps)
  const cur = others.map((k) => bpsOfKey(k) / 100)
  const sum = cur.reduce((a, b) => a + b, 0)
  const rest = 100 - p
  const alloc = others.map((_, i) => Math.max(1, Math.round(sum > 0 ? (cur[i]! / sum) * rest : rest / others.length)))
  let drift = rest - alloc.reduce((a, b) => a + b, 0)
  for (let i = 0; drift !== 0 && i < 1000; i++) {
    const j = i % alloc.length
    if (drift > 0) { alloc[j]!++; drift-- }
    else if (alloc[j]! > 1) { alloc[j]!--; drift++ }
  }
  const next = (k: string) => (k === key ? p : alloc[others.indexOf(k)]!) * 100
  return {
    burn: r.burn.on ? { on: true, bps: next('burn') } : r.burn,
    recipients: r.recipients.map((x) => ({ ...x, bps: next(x.id) })),
  }
}
