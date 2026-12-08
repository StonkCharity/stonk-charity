/**
 * When a charity's share goes out (operator, 8 Dec 2026): the moment it is worth $10 or more.
 * Below $10 it waits, but never for ever: after 24 h anything from $1 goes out anyway, so a quiet
 * token's charity is still paid. Shared by the keeper pass and the 30-second trigger so the two can
 * never disagree.
 */
export const SEND_NOW_USD = 10
export const SEND_LATE_USD = 1
export const LATE_MS = 24 * 3600 * 1000
/** If the SOL price cannot be read, $10 is taken as this many lamports (SOL ≈ $60 on 8 Dec → 0.17). */
export const FALLBACK_NOW_LAMPORTS = 170_000_000n

export type Decision = { send: boolean; why: string }

/**
 * `amount` in the quote's base units; `priceUsd` = USD per WHOLE quote unit (SOL by default, 9 dp).
 * Price unread: on SOL a fixed lamport amount stands in; on any other quote nothing goes at once,
 * and after 24 h whatever is there goes.
 */
export function donationDecision(amount: bigint, priceUsd: number | null, waitingSinceMs: number | null, nowMs: number, decimals = 9, native = true): Decision {
  const lamports = amount
  if (lamports <= 0n) return { send: false, why: 'nothing for the charity' }
  const usd = priceUsd !== null && priceUsd > 0 ? (Number(amount) / 10 ** decimals) * priceUsd : null
  if (usd === null ? native && lamports >= FALLBACK_NOW_LAMPORTS : usd >= SEND_NOW_USD) return { send: true, why: usd === null ? 'over the fallback amount (SOL price unread)' : `$${usd.toFixed(2)} ≥ $${SEND_NOW_USD}` }
  const late = waitingSinceMs !== null && nowMs - waitingSinceMs >= LATE_MS
  if (late && (usd === null ? (native ? lamports >= FALLBACK_NOW_LAMPORTS / 10n : true) : usd >= SEND_LATE_USD)) return { send: true, why: 'waited 24 h' }
  return { send: false, why: usd === null ? 'under the fallback amount' : `$${usd.toFixed(2)} < $${SEND_NOW_USD}` }
}

/** The charity's part of what a vault holds right now: already booked + its share of what is not yet split. */
export function charityPending(charityOwed: bigint, fresh: bigint, charityBps: number): bigint {
  return charityOwed + (fresh * BigInt(charityBps)) / 10_000n
}
