/**
 * Raydium LaunchLab: the bonding curve every StonkFun token trades on until it graduates.
 * Ported from ponsterm `src/lib/sol/launchlab.ts` (byte-checked against real StonkFun launches),
 * with two changes:
 *  - the connection is passed in (one module serves the site, the API and the keeper);
 *  - ⛔⛔ `ataOf` ALLOWS OFF-CURVE OWNERS. A Stonk Charity launch's creator is our program's vault
 *    PDA, and spl-token's default (`allowOwnerOffCurve = false`) THROWS on it.
 */
import { PublicKey, SystemProgram, type Connection, type TransactionInstruction } from '@solana/web3.js'
import {
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token'
import {
  Curve,
  LAUNCHPAD_PROGRAM,
  LaunchpadConfig,
  LaunchpadPool,
  PlatformConfig,
  buyExactInInstruction,
  getLaunchpadPoolMintAProgram,
  getLaunchpadPoolMintBProgram,
  getPdaCreatorVault,
  getPdaLaunchpadAuth,
  getPdaLaunchpadPoolId,
  getPdaPlatformVault,
} from '@raydium-io/raydium-sdk-v2'
import BN from 'bn.js'

export const LAUNCHLAB_PROGRAM = new PublicKey('LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj')
if (!LAUNCHLAB_PROGRAM.equals(LAUNCHPAD_PROGRAM)) throw new Error('the SDK names a different LaunchLab program than the one StonkFun documents')
export const WSOL = NATIVE_MINT
export { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID }

export const poolIdFor = (mintA: PublicKey, mintB: PublicKey = WSOL): PublicKey => getPdaLaunchpadPoolId(LAUNCHLAB_PROGRAM, mintA, mintB).publicKey

export type PoolView = {
  poolId: PublicKey
  mintA: PublicKey
  mintB: PublicKey
  decimalsA: number
  decimalsB: number
  tokenProgramA: PublicKey
  tokenProgramB: PublicKey
  vaultA: PublicKey
  vaultB: PublicKey
  creator: PublicKey
  platformId: PublicKey
  configId: PublicKey
  /** 0 = on the curve. Anything else has graduated or is migrating. */
  status: number
  virtualA: bigint
  virtualB: bigint
  realA: bigint
  realB: bigint
  totalSellA: bigint
  totalFundRaisingB: bigint
  supply: bigint
  quoteIsSol: boolean
  raw: ReturnType<typeof LaunchpadPool.decode>
}

const toBig = (v: BN) => BigInt(v.toString())

export function decodePool(poolId: PublicKey, data: Buffer): PoolView {
  const p = LaunchpadPool.decode(data)
  return {
    poolId,
    mintA: p.mintA,
    mintB: p.mintB,
    decimalsA: p.mintDecimalsA,
    decimalsB: p.mintDecimalsB,
    tokenProgramA: getLaunchpadPoolMintAProgram(p.mintProgramFlag),
    tokenProgramB: getLaunchpadPoolMintBProgram(p.mintProgramFlag),
    vaultA: p.vaultA,
    vaultB: p.vaultB,
    creator: p.creator,
    platformId: p.platformId,
    configId: p.configId,
    status: p.status,
    virtualA: toBig(p.virtualA),
    virtualB: toBig(p.virtualB),
    realA: toBig(p.realA),
    realB: toBig(p.realB),
    totalSellA: toBig(p.totalSellA),
    totalFundRaisingB: toBig(p.totalFundRaisingB),
    supply: toBig(p.supply),
    quoteIsSol: p.mintB.equals(WSOL),
    raw: p,
  }
}

/** The SOL pool for a token. Null when there is none. A failed read THROWS: it is not "no pool". */
export async function readPool(conn: Connection, mintA: PublicKey, mintB: PublicKey = WSOL): Promise<PoolView | null> {
  const poolId = poolIdFor(mintA, mintB)
  const info = await conn.getAccountInfo(poolId, 'confirmed')
  if (!info) return null
  return decodePool(poolId, info.data)
}

export type FeeConfig = { curveType: number; tradeFeeRate: BN; platformFeeRate: BN; creatorFeeRate: BN }
const feeCache = new Map<string, FeeConfig>()

export async function readFeeConfig(conn: Connection, view: Pick<PoolView, 'configId' | 'platformId'>): Promise<FeeConfig> {
  const key = `${view.configId.toBase58()}|${view.platformId.toBase58()}`
  const hit = feeCache.get(key)
  if (hit) return hit
  const [cfg, plat] = await conn.getMultipleAccountsInfo([view.configId, view.platformId], 'confirmed')
  if (!cfg || !plat) throw new Error('the pool names a config or platform account that does not exist')
  const c = LaunchpadConfig.decode(cfg.data)
  const pl = PlatformConfig.decode(plat.data)
  const out: FeeConfig = { curveType: c.curveType, tradeFeeRate: c.tradeFeeRate, platformFeeRate: pl.feeRate, creatorFeeRate: pl.creatorFeeRate }
  feeCache.set(key, out)
  return out
}

/** Tokens out for `amountB` lamports in, after every fee. Null when the curve refuses. (Standard mints carry no transfer tax.) */
export function quoteBuy(view: PoolView, fees: FeeConfig, amountB: bigint, slot = 0): bigint | null {
  try {
    const r = Curve.buyExactIn({ poolInfo: view.raw, amountB: new BN(amountB.toString()), protocolFeeRate: fees.tradeFeeRate, platformFeeRate: fees.platformFeeRate, curveType: fees.curveType, shareFeeRate: new BN(0), creatorFeeRate: fees.creatorFeeRate, transferFeeConfigA: undefined, slot })
    return toBig(r.amountA.amount)
  } catch {
    return null
  }
}

/** Lamports per whole token, as a float for display only. */
export function spotPrice(view: Pick<PoolView, 'virtualA' | 'realA' | 'virtualB' | 'realB' | 'decimalsA' | 'decimalsB'>): number {
  const a = Number(view.virtualA - view.realA) / 10 ** view.decimalsA
  const b = Number(view.virtualB + view.realB) / 10 ** view.decimalsB
  return a > 0 ? b / a : 0
}

/** ⛔ allowOwnerOffCurve = true: the vault is a PDA. */
export const ataOf = (owner: PublicKey, mint: PublicKey, program: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true, program)

/** The LaunchLab `buy_exact_in` alone, for `owner` paying from its WSOL ATA. */
export function buyExactIn(owner: PublicKey, view: PoolView, amountB: bigint, minA: bigint): TransactionInstruction {
  return buyExactInInstruction(
    LAUNCHLAB_PROGRAM,
    owner,
    getPdaLaunchpadAuth(LAUNCHLAB_PROGRAM).publicKey,
    view.configId,
    view.platformId,
    view.poolId,
    ataOf(owner, view.mintA, view.tokenProgramA),
    ataOf(owner, view.mintB, view.tokenProgramB),
    view.vaultA,
    view.vaultB,
    view.mintA,
    view.mintB,
    view.tokenProgramA,
    view.tokenProgramB,
    getPdaPlatformVault(LAUNCHLAB_PROGRAM, view.platformId, view.mintB).publicKey,
    getPdaCreatorVault(LAUNCHLAB_PROGRAM, view.creator, view.mintB).publicKey,
    new BN(amountB.toString()),
    new BN(minA.toString()),
  )
}

/**
 * A wallet's buy. SOL pair: wrap native SOL, buy, unwrap. Any other pair: pays from the wallet's own
 * quote-token account (it must hold enough; nothing is converted for it).
 */
export function buyInstructions(owner: PublicKey, view: PoolView, amountB: bigint, minA: bigint): TransactionInstruction[] {
  if (view.status !== 0) throw new Error('this pool has left its curve')
  const userA = ataOf(owner, view.mintA, view.tokenProgramA)
  const userB = ataOf(owner, view.mintB, view.tokenProgramB)
  if (!view.quoteIsSol) {
    return [createAssociatedTokenAccountIdempotentInstruction(owner, userA, owner, view.mintA, view.tokenProgramA), buyExactIn(owner, view, amountB, minA)]
  }
  return [
    createAssociatedTokenAccountIdempotentInstruction(owner, userA, owner, view.mintA, view.tokenProgramA),
    createAssociatedTokenAccountIdempotentInstruction(owner, userB, owner, view.mintB, view.tokenProgramB),
    SystemProgram.transfer({ fromPubkey: owner, toPubkey: userB, lamports: amountB }),
    createSyncNativeInstruction(userB, view.tokenProgramB),
    buyExactIn(owner, view, amountB, minA),
    createCloseAccountInstruction(userB, owner, owner, [], view.tokenProgramB),
  ]
}
