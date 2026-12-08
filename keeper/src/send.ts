/**
 * Signing and sending for the keeper. Priority fee from the RPC's recent fees (clamped), the same
 * signed bytes re-broadcast until the chain answers, and ⛔ "expired" concluded ONLY from a positive
 * chain answer (block height past lastValidBlockHeight AND no status), never from an RPC error.
 */
import { ComputeBudgetProgram, type AddressLookupTableAccount, type Connection, type Keypair, type TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js'

export type SendResult = { sig: string; status: 'landed' | 'failed' | 'expired' | 'unknown'; err?: unknown; logs?: string[] }

export async function priorityFee(conn: Connection, min = 20_000, max = 1_000_000): Promise<number> {
  try {
    const fees = await conn.getRecentPrioritizationFees()
    const xs = fees.map((f) => f.prioritizationFee).filter((x) => x > 0).sort((a, b) => a - b)
    const p75 = xs.length ? xs[Math.floor(xs.length * 0.75)] : min
    return Math.min(max, Math.max(min, p75))
  } catch {
    return min * 5
  }
}

export async function build(conn: Connection, payer: Keypair, ixs: TransactionInstruction[], opts: { cu: number; microLamports: number; luts?: AddressLookupTableAccount[]; signers?: Keypair[] }) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
  const msg = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: opts.cu }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: opts.microLamports }), ...ixs],
  }).compileToV0Message(opts.luts ?? [])
  const tx = new VersionedTransaction(msg)
  tx.sign([payer, ...(opts.signers ?? [])])
  return { tx, lastValidBlockHeight }
}

export async function simulate(conn: Connection, tx: VersionedTransaction): Promise<{ ok: boolean; err?: unknown; logs: string[]; units?: number }> {
  const r = await conn.simulateTransaction(tx, { sigVerify: false, commitment: 'confirmed' })
  return { ok: !r.value.err, err: r.value.err ?? undefined, logs: r.value.logs ?? [], units: r.value.unitsConsumed }
}

export async function sendUntilLanded(conn: Connection, tx: VersionedTransaction, lastValidBlockHeight: number, timeoutMs = 90_000): Promise<SendResult> {
  const raw = tx.serialize()
  const sig = (await import('bs58')).default.encode(tx.signatures[0])
  const t0 = Date.now()
  let lastSend = 0
  while (Date.now() - t0 < timeoutMs) {
    if (Date.now() - lastSend > 2_000) {
      lastSend = Date.now()
      await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {})
    }
    const st = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: false }).catch(() => null))?.value?.[0]
    if (st) {
      if (st.err) {
        const t = await conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 1 }).catch(() => null)
        return { sig, status: 'failed', err: st.err, logs: t?.meta?.logMessages ?? [] }
      }
      if (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized') {
        const t = await conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 1 }).catch(() => null)
        return { sig, status: 'landed', logs: t?.meta?.logMessages ?? [] }
      }
    } else if (st === null) {
      // a POSITIVE answer that it can never land: the chain is past the blockhash's last valid height
      const h = await conn.getBlockHeight('confirmed').catch(() => null)
      if (h !== null && h > lastValidBlockHeight + 5) {
        const again = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true }).catch(() => null))?.value?.[0]
        if (again === null) return { sig, status: 'expired' }
      }
    }
    await new Promise((r) => setTimeout(r, 700))
  }
  return { sig, status: 'unknown' }
}
