import { Connection, PublicKey } from '@solana/web3.js'
import { getAssociatedTokenAddressSync } from '@solana/spl-token'
const c = new Connection(process.env.SOL_RPC, 'confirmed')
const FWD = '5CEbueQnq1Ym2uSSx2xXds3jQAqT1BDnkA59RZobSPAG'
// off-curve standard creators on NON-SOL quotes, found 8 Dec (mint → creator, quote)
const cases = [
  ['Fmsv5zwwzSi6ZMqr3JE26qvh9qLMj8JHKPv5cb5SrY79', 'rGTNU9h1srAYTvAXnxDqyKaDJbSpdAWmHs3J6rLCrVV', '6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx'],
  ['CYQ1AncpC19uMxP3CXkA4nyfPauYGuNWvTYJuoMNyTjt', '8yLyo2W8kzrs5SrNxzkKssZ5VDpZWnPJVw7TNTp93r9R', 'HsRpHQn6VbyMs5b5j5SV6xQ2VvpvvCCzu19GjytVSCoz'],
]
for (const [mint, creator, quote] of cases) {
  const qi = await c.getAccountInfo(new PublicKey(quote))
  const ata = getAssociatedTokenAddressSync(new PublicKey(quote), new PublicKey(creator), true, qi.owner)
  const tok = await (await fetch(`https://stonkfun.xyz/api/public/v1/tokens/${mint}`)).json()
  const vol = tok?.data?.token?.market?.volume24hUsd
  const sigs = await c.getSignaturesForAddress(ata, { limit: 20 })
  let fromFwd = 0
  for (const s of sigs.slice(0, 8)) { const t = await c.getTransaction(s.signature, { maxSupportedTransactionVersion: 1 }); if (t && t.transaction.message.getAccountKeys().get(0).toBase58() === FWD) fromFwd++ }
  const bal = await c.getTokenAccountBalance(ata).catch(() => null)
  console.log(mint.slice(0, 6), 'quote', quote.slice(0, 6), 'creator ATA sigs', sigs.length, 'from forwarder', fromFwd, 'ATA balance', bal?.value.uiAmountString ?? 'no account', 'mcap/vol', tok?.data?.token?.market?.marketCapUsd?.toFixed?.(0), vol)
}
