/**
 * Raydium CPMM: where a StonkFun LaunchLab pool graduates to. Used for the burn leg after
 * graduation and for market caps.
 *
 * ⭐ Observed 8 Dec 2026 on STONK10 (graduated, SOL): the CPMM pool is the PDA of (amm config
 * `CRRS5ieQ…AtjQ`, mintA, mintB) and its `poolCreator` is StonkFun's forwarder — that is how
 * StonkFun keeps forwarding creator fees after graduation. The config is read off the pool account
 * itself; the constant here only finds it.
 */
import { PublicKey, type Connection, type TransactionInstruction } from '@solana/web3.js'
import { CREATE_CPMM_POOL_PROGRAM, CpmmConfigInfoLayout, CpmmPoolInfoLayout, CurveCalculator, getPdaPoolAuthority, getPdaPoolId, makeSwapCpmmBaseInInstruction } from '@raydium-io/raydium-sdk-v2'
import BN from 'bn.js'
import { WSOL, ataOf } from './launchlab.ts'

export const CPMM = CREATE_CPMM_POOL_PROGRAM
export const STONKFUN_CPMM_CONFIGS = [new PublicKey('CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ')]

export type CpmmView = {
  poolId: PublicKey
  configId: PublicKey
  mintA: PublicKey
  mintB: PublicKey
  vaultA: PublicKey
  vaultB: PublicKey
  programA: PublicKey
  programB: PublicKey
  observationId: PublicKey
  /** Reserves net of the fees parked in the vaults. */
  reserveA: bigint
  reserveB: bigint
  decimalsA: number
  decimalsB: number
  tradeFeeRate: BN
  creatorFeeRate: BN
  protocolFeeRate: BN
  fundFeeRate: BN
  creatorFeeOnInput: boolean
  feeOn: number
  enableCreatorFee: boolean
}

const order = (a: PublicKey, b: PublicKey) => (Buffer.compare(a.toBuffer(), b.toBuffer()) < 0 ? [a, b] : [b, a])

/** The graduated pool of `mint`/SOL, or null when none exists under a known StonkFun config. A failed read throws. */
export async function readCpmmFor(conn: Connection, mint: PublicKey, quote: PublicKey = WSOL): Promise<CpmmView | null> {
  const [a, b] = order(mint, quote)
  for (const cfg of STONKFUN_CPMM_CONFIGS) {
    const poolId = getPdaPoolId(CPMM, cfg, a, b).publicKey
    const v = await readCpmm(conn, poolId)
    if (v) return v
  }
  return null
}

export async function readCpmm(conn: Connection, poolId: PublicKey): Promise<CpmmView | null> {
  const info = await conn.getAccountInfo(poolId, 'confirmed')
  if (!info) return null
  if (!info.owner.equals(CPMM)) throw new Error('not a CPMM pool')
  const p = CpmmPoolInfoLayout.decode(info.data)
  const [cfg, va, vb] = await conn.getMultipleAccountsInfo([p.configId, p.vaultA, p.vaultB], 'confirmed')
  if (!cfg || !va || !vb) throw new Error('CPMM pool accounts unreadable')
  const c = CpmmConfigInfoLayout.decode(cfg.data)
  const amt = (d: Buffer) => d.readBigUInt64LE(64)
  const big = (x: BN) => BigInt(x.toString())
  const parkedA = big(p.protocolFeesMintA) + big(p.fundFeesMintA) + big(p.creatorFeesMintA)
  const parkedB = big(p.protocolFeesMintB) + big(p.fundFeesMintB) + big(p.creatorFeesMintB)
  return {
    poolId,
    configId: p.configId,
    mintA: p.mintA,
    mintB: p.mintB,
    vaultA: p.vaultA,
    vaultB: p.vaultB,
    programA: p.mintProgramA,
    programB: p.mintProgramB,
    observationId: p.observationId,
    reserveA: amt(va.data) - parkedA,
    reserveB: amt(vb.data) - parkedB,
    decimalsA: p.mintDecimalA,
    decimalsB: p.mintDecimalB,
    tradeFeeRate: c.tradeFeeRate,
    creatorFeeRate: c.creatorFeeRate ?? new BN(0),
    protocolFeeRate: c.protocolFeeRate,
    fundFeeRate: c.fundFeeRate,
    // feeOn 0 = both tokens, 1 = only token0, 2 = only token1 (Raydium's enum). Set per quote in quoteIn().
    creatorFeeOnInput: false,
    feeOn: p.feeOn,
    enableCreatorFee: Boolean(p.enableCreatorFee),
  }
}

/** Tokens out for `amount` of the quote in (SOL by default). */
export function quoteSolIn(v: CpmmView, lamports: bigint, quote: PublicKey = WSOL): bigint {
  const solIsA = v.mintA.equals(quote)
  const onInput = v.enableCreatorFee && (v.feeOn === 0 || (v.feeOn === 1 && solIsA) || (v.feeOn === 2 && !solIsA))
  const r = CurveCalculator.swapBaseInput(
    new BN(lamports.toString()),
    new BN((solIsA ? v.reserveA : v.reserveB).toString()),
    new BN((solIsA ? v.reserveB : v.reserveA).toString()),
    v.tradeFeeRate,
    onInput ? v.creatorFeeRate : new BN(0),
    v.protocolFeeRate,
    v.fundFeeRate,
    onInput,
  )
  return BigInt(r.outputAmount.toString())
}

/** quote → token swap for `owner` paying from its quote ATA (WSOL ATA on SOL) into its token ATA. */
export function swapSolIn(owner: PublicKey, v: CpmmView, lamports: bigint, minOut: bigint, quote: PublicKey = WSOL): TransactionInstruction {
  const solIsA = v.mintA.equals(quote)
  const [inMint, outMint] = solIsA ? [v.mintA, v.mintB] : [v.mintB, v.mintA]
  const [inVault, outVault] = solIsA ? [v.vaultA, v.vaultB] : [v.vaultB, v.vaultA]
  const [inProg, outProg] = solIsA ? [v.programA, v.programB] : [v.programB, v.programA]
  return makeSwapCpmmBaseInInstruction(
    CPMM,
    owner,
    getPdaPoolAuthority(CPMM).publicKey,
    v.configId,
    v.poolId,
    ataOf(owner, inMint, inProg),
    ataOf(owner, outMint, outProg),
    inVault,
    outVault,
    inProg,
    outProg,
    inMint,
    outMint,
    v.observationId,
    new BN(lamports.toString()),
    new BN(minOut.toString()),
  )
}

/** Quote per whole token from reserves, display only. */
export function cpmmPrice(v: CpmmView, quote: PublicKey = WSOL): number {
  const solIsA = v.mintA.equals(quote)
  const sol = Number(solIsA ? v.reserveA : v.reserveB) / 10 ** (solIsA ? v.decimalsA : v.decimalsB)
  const tok = Number(solIsA ? v.reserveB : v.reserveA) / 10 ** (solIsA ? v.decimalsB : v.decimalsA)
  return tok > 0 ? sol / tok : 0
}
