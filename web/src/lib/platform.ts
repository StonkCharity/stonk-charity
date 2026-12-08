/**
 * Stonk Charity's own token, read from the chain (it is launched on StonkFun directly, so it is not
 * in our launch list and has no charity terms of its own). Loaded on demand: it pulls in the Raydium
 * SDK for the pool layouts.
 *
 * ⛔ A failed read THROWS; the caller shows a dash, never a zero.
 */
import { PublicKey, type Connection } from '@solana/web3.js'
import { unpackMint } from '@solana/spl-token'
import { WSOL, decodePool, readPool, spotPrice } from '../../../lib/launchlab.ts'
import { cpmmPrice, readCpmmFor } from '../../../lib/cpmm.ts'

export type PlatformView = {
  stage: 'curve' | 'migrating' | 'graduated'
  progress: number | null
  priceSol: number | null
  marketCapSol: number | null
  supply: bigint
  decimals: number
  /**
   * USD market cap when the pair is NOT SOL (StonkFun's own figure, via /api/main-market).
   * Null on a SOL pair: the page computes it from marketCapSol × the SOL price.
   */
  capUsd: number | null
}

async function stonkfunCapUsd(): Promise<number | null> {
  try {
    const r = await fetch('/api/main-market', { cache: 'no-store' })
    const j = await r.json()
    return typeof j?.marketCapUsd === 'number' && j.marketCapUsd > 0 ? j.marketCapUsd : null
  } catch {
    return null
  }
}

/**
 * ⭐ Reads the EXACT pool the watcher saw created (any pair: most StonkFun launches are not SOL
 * paired). Without a recorded pool it falls back to the SOL pool.
 */
export async function readPlatform(conn: Connection, mintStr: string, poolStr = ''): Promise<PlatformView | null> {
  const mint = new PublicKey(mintStr)
  const info = await conn.getAccountInfo(mint, 'confirmed')
  if (!info) return null
  const m = unpackMint(mint, info, info.owner)
  let pool = null
  if (poolStr) {
    const pi = await conn.getAccountInfo(new PublicKey(poolStr), 'confirmed')
    if (pi) pool = decodePool(new PublicKey(poolStr), pi.data as Buffer)
  } else pool = await readPool(conn, mint)
  if (!pool) return null
  if (!pool.mintB.equals(WSOL)) {
    // not a SOL pair: the stage from the pool, the money figure from StonkFun
    return {
      stage: pool.status === 0 ? 'curve' : 'graduated',
      progress: pool.status === 0 && pool.totalFundRaisingB > 0n ? Math.min(1, Number(pool.realB) / Number(pool.totalFundRaisingB)) : null,
      priceSol: null, marketCapSol: null, supply: m.supply, decimals: m.decimals, capUsd: await stonkfunCapUsd(),
    }
  }
  let stage: PlatformView['stage'] = pool.status === 0 ? 'curve' : 'migrating'
  let priceSol: number | null = null
  let progress: number | null = null
  if (pool.status === 0) {
    const p = spotPrice(pool)
    priceSol = p > 0 ? p : null
    progress = pool.totalFundRaisingB > 0n ? Math.min(1, Number(pool.realB) / Number(pool.totalFundRaisingB)) : null
  } else {
    const cp = await readCpmmFor(conn, mint)
    if (cp) { stage = 'graduated'; const p = cpmmPrice(cp); priceSol = p > 0 ? p : null }
  }
  return {
    stage, progress, priceSol, supply: m.supply, decimals: m.decimals,
    marketCapSol: priceSol === null ? null : (priceSol * Number(m.supply)) / 10 ** m.decimals,
    capUsd: null,
  }
}
