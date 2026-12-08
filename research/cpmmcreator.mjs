import { Connection, PublicKey } from '@solana/web3.js'
import { readCpmmFor } from '../lib/cpmm.ts'
const c = new Connection(process.env.SOL_RPC, 'confirmed')
const toks = []
for (const q of ['So11111111111111111111111111111111111111112', '6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W']) {
  const j = await (await fetch(`https://stonkfun.xyz/api/public/v1/tokens?status=graduated&quoteMint=${q}&pageSize=6`)).json()
  for (const t of j.data?.tokens ?? []) toks.push([t.mint, q, t.symbol, t.quote?.symbol])
}
const seen = {}
for (const [m, q, sym, qs] of toks) {
  const v = await readCpmmFor(c, new PublicKey(m), new PublicKey(q)).catch(() => null)
  if (!v) { seen['no CRRS5 pool'] = (seen['no CRRS5 pool'] || 0) + 1; continue }
  const d = (await c.getAccountInfo(v.poolId)).data
  const creator = new PublicKey(d.subarray(40, 72)).toBase58()
  seen[`${qs}: creator ${creator.slice(0, 6)}`] = (seen[`${qs}: creator ${creator.slice(0, 6)}`] || 0) + 1
}
console.log(seen)
