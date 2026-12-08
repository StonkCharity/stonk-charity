import { Connection, SendTransactionError } from '@solana/web3.js'

/**
 * The browser's RPC: our API's `/api/rpc` proxy (the paid key never ships in the page). Single calls
 * only (batches are refused) and only whitelisted methods.
 *
 * ⛔ NO WEBSOCKETS. The proxy is plain HTTP, so `confirmTransaction` (a signature subscription) would
 * hang; confirmation here polls `getSignatureStatuses`.
 */
let conn: Connection | null = null
export function rpc(): Connection {
  if (!conn) conn = new Connection(`${location.origin}/api/rpc`, { commitment: 'confirmed' })
  return conn
}

export type Sent =
  | { state: 'confirmed'; sig: string }
  /** It LANDED and failed: the fee was spent, nothing else moved. */
  | { state: 'failed'; sig: string; err: unknown; logs: string[] }
  /** ⛔ Concluded only from a positive answer: the block height passed the blockhash and the chain has no record. */
  | { state: 'expired'; sig: string }
  /** We could not tell. Never read as failure or success. */
  | { state: 'unknown'; sig: string }

/** Refused before it ran (the RPC's preflight simulation): nothing was spent. */
export class Refused extends Error {
  logs: string[]
  constructor(message: string, logs: string[]) {
    super(message)
    this.logs = logs
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function logsOf(e: unknown): string[] {
  const x = e as { logs?: unknown; transactionLogs?: unknown } | null
  const l = (x && (Array.isArray(x.transactionLogs) ? x.transactionLogs : Array.isArray(x.logs) ? x.logs : null)) as string[] | null
  return l ?? []
}

/**
 * Send signed bytes and wait for a definite answer.
 * ⚠ The RPC's own preflight runs first, so a transaction that would fail is refused for free.
 * ⚠ Rebroadcast every few seconds while waiting (maxRetries 0 leaves that to us).
 */
export async function sendAndConfirm(c: Connection, raw: Uint8Array, lastValidBlockHeight: number, onSent?: (sig: string) => void): Promise<Sent> {
  let sig: string
  try {
    sig = await c.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 0 })
  } catch (e) {
    if (e instanceof SendTransactionError || /simulation failed|preflight/i.test(String((e as Error)?.message))) {
      throw new Refused(String((e as Error).message), logsOf(e))
    }
    throw e
  }
  onSent?.(sig)
  const t0 = Date.now()
  for (let i = 1; Date.now() - t0 < 180_000; i++) {
    await sleep(1500)
    const st = await c.getSignatureStatuses([sig]).then((r) => r.value[0], () => undefined)
    if (st?.err) {
      const tx = await c.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }).catch(() => null)
      return { state: 'failed', sig, err: st.err, logs: tx?.meta?.logMessages ?? [] }
    }
    if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return { state: 'confirmed', sig }
    if (st === null && i % 3 === 0) {
      const height = await c.getBlockHeight('confirmed').catch(() => null)
      if (height !== null && height > lastValidBlockHeight) {
        // one more positive look before calling it expired
        const again = await c.getSignatureStatuses([sig], { searchTransactionHistory: true }).then((r) => r.value[0], () => undefined)
        if (again === null) return { state: 'expired', sig }
      }
      void c.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {})
    }
  }
  return { state: 'unknown', sig }
}
