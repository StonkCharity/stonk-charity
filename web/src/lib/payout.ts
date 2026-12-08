/**
 * "Pay now": sends a wallet leg what it is owed, from the connected wallet (permissionless: anyone may
 * pay a wallet leg; the money goes to the leg's own address, never to whoever presses the button).
 * Loaded on demand (it pulls in the program client).
 *
 * SOL pairs: `pay_wallet` sends lamports. Token pairs: `pay_wallet_token` pays into the recipient's
 * token account for the quote, created first if missing (idempotent; the presser pays its deposit).
 * ⛔ The quote's token program is READ from the mint account (classic SPL or Token-2022), not assumed.
 */
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction, type TransactionInstruction } from '@solana/web3.js'
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { payWalletIx, payWalletTokenIx, SOL_QUOTE, isNative, type Quote } from '../../../lib/charity.ts'
import { rpc, sendAndConfirm, Refused } from './rpc.ts'
import { isRejection } from './wallet.tsx'

export type PayResult = { ok: true; sig: string } | { ok: false; error: string; sig?: string }

/** The quote of a pair: SOL, or the mint with its token program read off the chain. */
async function readQuote(quoteMint: string | undefined): Promise<Quote> {
  if (!quoteMint) return SOL_QUOTE
  const mint = new PublicKey(quoteMint)
  if (isNative(mint)) return SOL_QUOTE
  const info = await rpc().getAccountInfo(mint, 'confirmed')
  if (!info) throw new Error('The pair\u2019s token could not be read')
  if (!info.owner.equals(TOKEN_PROGRAM_ID) && !info.owner.equals(TOKEN_2022_PROGRAM_ID)) throw new Error('The pair\u2019s token is not an SPL token')
  return { mint, program: info.owner }
}

export async function payWallet(o: {
  payer: PublicKey; mint: string; leg: number; recipient: string
  /** The launch's quote mint; omitted or SOL = a SOL pair. */
  quoteMint?: string
  signTransactions: (t: VersionedTransaction[]) => Promise<VersionedTransaction[]>
}): Promise<PayResult> {
  const conn = rpc()
  let signed: VersionedTransaction
  let lvbh: number
  try {
    const quote = await readQuote(o.quoteMint)
    const mint = new PublicKey(o.mint)
    const recipient = new PublicKey(o.recipient)
    const pay: TransactionInstruction[] = isNative(quote)
      ? [payWalletIx({ mint, leg: o.leg, recipient })]
      : [
          createAssociatedTokenAccountIdempotentInstruction(o.payer, getAssociatedTokenAddressSync(quote.mint, recipient, true, quote.program), recipient, quote.mint, quote.program),
          payWalletTokenIx({ mint, leg: o.leg, recipient, quote }),
        ]
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
    lvbh = lastValidBlockHeight
    const msg = new TransactionMessage({
      payerKey: o.payer,
      recentBlockhash: blockhash,
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: isNative(quote) ? 30_000 : 80_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }),
        ...pay,
      ],
    }).compileToV0Message()
    const [s] = await o.signTransactions([new VersionedTransaction(msg)])
    if (!s) return { ok: false, error: 'The wallet returned nothing to send. Nothing left your wallet.' }
    signed = s
  } catch (e) {
    return { ok: false, error: isRejection(e) ? 'You cancelled in your wallet. Nothing was signed.' : `${(e as Error)?.message ?? e}. Nothing left your wallet.` }
  }
  try {
    const r = await sendAndConfirm(conn, signed.serialize(), lvbh)
    if (r.state === 'confirmed') return { ok: true, sig: r.sig }
    if (r.state === 'failed') return { ok: false, error: 'The payment failed on chain. Only the network fee was spent.', sig: r.sig }
    if (r.state === 'expired') return { ok: false, error: 'The payment expired without landing. Nothing left your wallet.', sig: r.sig }
    return { ok: false, error: 'The payment was sent but could not be confirmed yet.', sig: r.sig }
  } catch (e) {
    if (e instanceof Refused) {
      const rent = /insufficient funds for rent|InsufficientFundsForRent/i.test(e.logs.join('\n') + e.message)
      return { ok: false, error: rent ? 'That amount is below the minimum an empty Solana wallet can hold. It is paid once more has built up. Nothing left your wallet.' : 'The network refused the payment before it ran. Nothing left your wallet.' }
    }
    return { ok: false, error: 'The RPC did not answer. Check your wallet history before trying again.' }
  }
}
