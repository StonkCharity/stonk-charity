/**
 * Jupiter route for `convert`: the charity's booked quote tokens (a quote donate.gg refuses, e.g. a
 * stock token) sold for SOL, delivered into the VAULT's own WSOL account. The vault (a PDA) is the
 * route's user; our program signs for it in the CPI.
 *
 * ⚠ The route and its floor are Jupiter's answer, re-quoted right before signing; the program
 * checks only that the vault's quote fell by ≤ amount and its WSOL rose by ≥ the floor (the trusted
 * hop documented in the program). Slippage 1%: a stock token's routes are thin.
 * ⚠ Jupiter's lite API rate-limits by IP (it 429'd the shared box before): one call per convert.
 */
import { PublicKey, TransactionInstruction, type AddressLookupTableAccount, type Connection } from '@solana/web3.js'
import { ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, createAssociatedTokenAccountIdempotentInstruction } from '@solana/spl-token'

const API = process.env.JUPITER_API ?? 'https://lite-api.jup.ag/swap/v1'
export const CONVERT_SLIPPAGE_BPS = Number(process.env.CONVERT_SLIPPAGE_BPS ?? 100)

type JupIx = { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string }
const toIx = (j: JupIx) =>
  new TransactionInstruction({ programId: new PublicKey(j.programId), keys: j.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })), data: Buffer.from(j.data, 'base64') })

/**
 * `shared`: Jupiter's shared-accounts mode (fewer accounts). Some routes refuse it with Jupiter
 * error 6022 InvalidFeeWallet (seen on an SPYX route, 8 Dec); the pass then asks again without it.
 */
export async function convertRoute(conn: Connection, o: { vault: PublicKey; vaultWsol: PublicKey; quoteMint: PublicKey; amount: bigint; shared?: boolean; payer?: PublicKey }) {
  const q = new URL(`${API}/quote`)
  q.searchParams.set('inputMint', o.quoteMint.toBase58())
  q.searchParams.set('outputMint', NATIVE_MINT.toBase58())
  q.searchParams.set('amount', o.amount.toString())
  q.searchParams.set('slippageBps', String(CONVERT_SLIPPAGE_BPS))
  q.searchParams.set('restrictIntermediateTokens', 'true')
  q.searchParams.set('maxAccounts', '40')
  // fork tests only: some AMM programs (e.g. Scorch) cannot run on a surfpool fork. Off on mainnet.
  if (process.env.JUPITER_EXCLUDE_DEXES) q.searchParams.set('excludeDexes', process.env.JUPITER_EXCLUDE_DEXES)
  const quote = await (await fetch(q, { signal: AbortSignal.timeout(10_000) })).json()
  if (!quote?.outAmount) throw new Error(`Jupiter has no route: ${JSON.stringify(quote).slice(0, 160)}`)
  const r = await fetch(`${API}/swap-instructions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ quoteResponse: quote, userPublicKey: o.vault.toBase58(), wrapAndUnwrapSol: false, destinationTokenAccount: o.vaultWsol.toBase58(), useSharedAccounts: o.shared ?? true, dynamicComputeUnitLimit: false }),
  })
  const j = await r.json()
  if (!j?.swapInstruction) throw new Error(`Jupiter refused the swap instructions: ${JSON.stringify(j).slice(0, 160)}`)
  const luts: AddressLookupTableAccount[] = []
  for (const a of j.addressLookupTableAddresses ?? []) {
    const t = (await conn.getAddressLookupTable(new PublicKey(a))).value
    if (t) luts.push(t)
  }
  /*
   * ⚠ Plain (non-shared) routes pass through intermediate tokens and need the VAULT to own token
   * accounts for them (else Jupiter 6025 InvalidTokenAccount). Jupiter's setup instructions create
   * them but name the vault as payer, which cannot sign outside our program. So: only
   * "create associated token account (idempotent)" is accepted, re-issued with the KEEPER paying the
   * rent; each creates an account OWNED BY THE VAULT. Anything else in setup is refused.
   */
  const setup: TransactionInstruction[] = []
  for (const raw of j.setupInstructions ?? []) {
    const ix = toIx(raw)
    if (!ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) throw new Error(`Jupiter setup asks for program ${ix.programId.toBase58()}: refused`)
    // ATA create accounts: [payer, ata, owner, mint, system, token program]
    const [, ata, owner, mint, , tokenProgram] = ix.keys.map((k) => k.pubkey)
    if (!owner.equals(o.vault)) throw new Error('Jupiter setup creates an account for someone other than the vault: refused')
    if (!o.payer) throw new Error('setup needs a payer')
    setup.push(createAssociatedTokenAccountIdempotentInstruction(o.payer, ata, owner, mint, tokenProgram))
  }
  const labels = (quote.routePlan ?? []).map((r: { swapInfo?: { label?: string } }) => r.swapInfo?.label ?? '?').join(' > ')
  return { swap: toIx(j.swapInstruction), setup, labels, minOut: BigInt(quote.otherAmountThreshold), outAmount: BigInt(quote.outAmount), luts }
}
