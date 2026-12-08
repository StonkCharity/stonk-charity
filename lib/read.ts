/**
 * Every Stonk Charity launch, read off the chain in a handful of calls.
 *
 * ⛔ A launch is LISTED only when all of these hold, each read, none assumed:
 *   - our program holds Terms for the mint (so the split is fixed on chain);
 *   - the mint's SOL LaunchLab pool exists and names the vault as `creator` (so StonkFun forwards
 *     to the vault) on StonkFun's standard platform (so StonkFun adopts it).
 * Terms whose launch never landed, or landed on another pool shape, are dropped: showing them would
 * advertise a charity that receives nothing.
 * ⛔ A failed read THROWS. It is never an empty list.
 */
import { PublicKey, type Connection } from '@solana/web3.js'
import { ExtensionType, TOKEN_2022_PROGRAM_ID, getExtensionData, unpackMint } from '@solana/spl-token'
import { unpack as unpackTokenMetadata } from '@solana/spl-token-metadata'
import { PROGRAM_ID, TERMS_SIZE, decodeTerms, vaultPda, vaultQuote, type Terms } from './charity.ts'
import { decodePool, poolIdFor, WSOL } from './launchlab.ts'
import { quoteRoute, type QuoteRoute } from './quotes.ts'
import { readCpmmFor, cpmmPrice } from './cpmm.ts'

export type LaunchRow = {
  mint: string
  name: string
  symbol: string
  uri: string
  creator: string
  configId: string
  charityBps: number
  legs: { kind: string; bps: number; wallet?: string; id?: string; owed: string; paid: string }[]
  /** The pair: quote mint, its decimals and how the charity's share reaches donate.gg. */
  quote: { mint: string; decimals: number; route: QuoteRoute }
  /** Lifetime donated IN THE QUOTE (lamports on SOL pairs), from the Terms account (exact, on chain). */
  donated: string
  /** Token pairs donate.gg refuses: SOL converted for the charity, donated / waiting (lamports). */
  donatedSol: string
  charitySolOwed: string
  /** Lamports in the vault not yet split (forwarded since the last split). */
  undistributed: string
  /** Booked to the charity, waiting for the next donation. */
  charityOwed: string
  stage: 'curve' | 'migrating' | 'graduated'
  /** Fraction of the raise reached, 0..1, curve only. */
  progress: number | null
  /** Quote per whole token. Null when unreadable. (priceSol / marketCapSol: the same, SOL pairs only.) */
  priceQuote: number | null
  marketCapQuote: number | null
  priceSol: number | null
  supply: string
  decimals: number
  marketCapSol: number | null
  registeredAt: number
  poolId: string
}

/** All Terms accounts. */
export async function readAllTerms(conn: Connection): Promise<Terms[]> {
  const accs = await conn.getProgramAccounts(PROGRAM_ID, { commitment: 'confirmed', filters: [{ dataSize: TERMS_SIZE }] })
  return accs.map((a) => decodeTerms(a.pubkey, a.account.data as Buffer))
}

const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n))

async function many(conn: Connection, keys: PublicKey[]) {
  const out = []
  for (const c of chunks(keys, 100)) out.push(...(await conn.getMultipleAccountsInfo(c, 'confirmed')))
  return out
}

export async function readLaunches(conn: Connection, opts: { platform?: string } = {}): Promise<LaunchRow[]> {
  const terms = await readAllTerms(conn)
  if (terms.length === 0) return []
  const pools = terms.map((t) => poolIdFor(t.mint, t.quote.mint))
  const vaults = terms.map((t) => vaultPda(t.mint))
  // SOL pairs: the vault's lamports; token pairs: the vault's quote ATA
  const balanceKeys = terms.map((t, i) => (t.quote.mint.equals(WSOL) ? vaults[i] : vaultQuote(vaults[i], t.quote)))
  const quoteMints = [...new Set(terms.map((t) => t.quote.mint.toBase58()))].map((k) => new PublicKey(k))
  const [poolInfos, balInfos, mintInfos, quoteInfos] = [await many(conn, pools), await many(conn, balanceKeys), await many(conn, terms.map((t) => t.mint)), await many(conn, quoteMints)]
  const qinfo = new Map(quoteMints.map((q, i) => [q.toBase58(), quoteInfos[i]]))
  const rows: LaunchRow[] = []
  for (let i = 0; i < terms.length; i++) {
    const t = terms[i]
    const pi = poolInfos[i]
    const mi = mintInfos[i]
    const qi = qinfo.get(t.quote.mint.toBase58())
    if (!pi || !mi || !qi) continue
    const view = decodePool(pools[i], pi.data as Buffer)
    if (!view.creator.equals(vaults[i])) continue
    if (!view.mintB.equals(t.quote.mint)) continue
    if (opts.platform && view.platformId.toBase58() !== opts.platform) continue
    const native = t.quote.mint.equals(WSOL)
    const mint = unpackMint(t.mint, mi, TOKEN_2022_PROGRAM_ID)
    const quoteDecimals = native ? 9 : unpackMint(t.quote.mint, qi, qi.owner).decimals
    const held = t.legs.reduce((s, l) => s + l.owed, 0n) + t.charityOwed
    const bi = balInfos[i]
    const bal = native ? BigInt(bi?.lamports ?? 0) : bi && bi.data.length >= 72 ? (bi.data as Buffer).readBigUInt64LE(64) : 0n
    const floor = native ? t.floor : 0n
    const undistributed = bal > floor + held ? bal - floor - held : 0n
    let stage: LaunchRow['stage'] = view.status === 0 ? 'curve' : 'migrating'
    let priceQuote: number | null = null
    let progress: number | null = null
    if (view.status === 0) {
      const a = Number(view.virtualA - view.realA) / 10 ** view.decimalsA
      const b = Number(view.virtualB + view.realB) / 10 ** quoteDecimals
      priceQuote = a > 0 ? b / a : null
      progress = Math.min(1, Number(view.realB) / Number(view.totalFundRaisingB))
    } else {
      const cp = await readCpmmFor(conn, t.mint, t.quote.mint).catch(() => null)
      if (cp) {
        stage = 'graduated'
        priceQuote = cpmmPrice(cp, t.quote.mint)
      }
    }
    const supply = mint.supply
    const md = metadataFromMint(mint.tlvData)
    const capQuote = priceQuote === null ? null : (priceQuote * Number(supply)) / 10 ** mint.decimals
    rows.push({
      mint: t.mint.toBase58(),
      name: md?.name ?? '',
      symbol: md?.symbol ?? '',
      uri: md?.uri ?? '',
      creator: t.creator.toBase58(),
      configId: t.configId.toBase58(),
      charityBps: t.charityBps,
      quote: { mint: t.quote.mint.toBase58(), decimals: quoteDecimals, route: quoteRoute(t.quote.mint, qi as never) },
      legs: t.legs.map((l) => ({ kind: l.kind, bps: l.bps, ...(l.wallet ? { wallet: l.wallet.toBase58() } : {}), ...(l.id !== undefined ? { id: l.id.toString() } : {}), owed: l.owed.toString(), paid: l.paid.toString() })),
      donated: t.donated.toString(),
      donatedSol: t.donatedSol.toString(),
      charitySolOwed: t.charitySolOwed.toString(),
      charityOwed: t.charityOwed.toString(),
      undistributed: undistributed.toString(),
      stage,
      progress,
      priceQuote,
      marketCapQuote: capQuote,
      priceSol: native ? priceQuote : null,
      supply: supply.toString(),
      decimals: mint.decimals,
      marketCapSol: native ? capQuote : null,
      registeredAt: t.registeredAt,
      poolId: pools[i].toBase58(),
    })
  }
  return rows
}

/** Token-2022 metadata lives in the mint itself (LaunchLab writes it there). */
export function metadataFromMint(tlv: Buffer): { name: string; symbol: string; uri: string } | null {
  const d = getExtensionData(ExtensionType.TokenMetadata, tlv)
  if (!d) return null
  const md = unpackTokenMetadata(d)
  return { name: md.name, symbol: md.symbol, uri: md.uri }
}
