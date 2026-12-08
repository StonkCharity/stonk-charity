/**
 * A Stonk Charity launch: two transactions, signed together, SENT IN ORDER.
 *
 *  1. `register`: our program writes the terms for ever. The MINT keypair signs while the mint does
 *     not exist, so the program knows terms precede the launch; the vault's rent floor is prepaid.
 *  2. The StonkFun launch itself, exactly the shape `/launchlab/pricing` publishes (standard mode,
 *     SOL pair, allowConfig then curveRule appended read-only), with ONE difference that LaunchLab
 *     allows: `creator` = our vault PDA (it does not sign) while the launcher's wallet is `payer`.
 *     The dev buy follows in the same transaction, to the launcher's wallet.
 *
 * ⛔⛔ Never send 2 before 1 has CONFIRMED: a pool whose creator is the vault but which has no terms
 * would collect fees nobody can split. `register` refuses once the mint exists, so 1 after 2 fails.
 * ⛔ One mint keypair per prepared launch, reused on every resend: a retry fails on the existing
 * mint instead of making a second token.
 */
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionMessage, VersionedTransaction, type AddressLookupTableAccount, type TransactionInstruction } from '@solana/web3.js'
import { getPdaLaunchpadAuth, getPdaLaunchpadVaultId, initializeWithToken2022 } from '@raydium-io/raydium-sdk-v2'
import BN from 'bn.js'
import { LAUNCHLAB_PROGRAM, TOKEN_2022_PROGRAM_ID, WSOL, buyInstructions, poolIdFor, quoteBuy, type FeeConfig, type PoolView } from './launchlab.ts'
import { type StonkPricing } from './stonkfun.ts'
import { registerIx, splitProblems, vaultPda, type Leg } from './charity.ts'

const EXPECT = { curveType: 'ConstantCurve', migrateType: 'cpmm', baseDecimals: 6 } as const
export const DEV_BUY_MAX_PERCENT = 50

export type CharityLaunchSpec = {
  payer: PublicKey
  pricing: StonkPricing
  name: string
  symbol: string
  /** Metadata JSON's https link, already published and fetched back. */
  uri: string
  /** Lamports for the dev buy. 0n = none. */
  devBuy: bigint
  configId: PublicKey
  /** 'standard' (normal start) or 'thick' ($20K start). The pricing passed must be the matching answer. */
  curve?: 'standard' | 'thick'
  charityBps: number
  legs: Leg[]
}

/** Why pricing cannot be built from, or null. */
export function pricingProblem(p: StonkPricing): string | null {
  if (p.curve.programId !== LAUNCHLAB_PROGRAM.toBase58()) return `pricing names program ${p.curve.programId}, not LaunchLab`
  if (p.curve.curveType !== EXPECT.curveType) return `pricing names a ${p.curve.curveType}`
  if (p.curve.migrateType !== EXPECT.migrateType) return `pricing migrates to ${p.curve.migrateType}`
  if (p.curve.baseDecimals !== EXPECT.baseDecimals) return `pricing wants ${p.curve.baseDecimals} decimals`
  const v = p.curve.vesting
  if (v && (v.totalLockedAmount !== '0' || v.cliffPeriod !== '0' || v.unlockPeriod !== '0')) return 'pricing asks for vesting'
  if ((p.curve.cpmmCreatorFeeOn ?? 0) !== 0) return 'pricing asks for a cpmm creator-fee mode'
  if (!(BigInt(p.raise.raw) > 0n)) return 'pricing has no raise'
  if (p.allowConfig?.available?.standard === false) return `StonkFun is not taking standard launches paired with ${p.quote.symbol} right now`
  if (p.curveRule?.admits && p.curveRule.admits.standard === false) return `StonkFun does not admit this curve for ${p.quote.symbol} right now`
  for (const k of [p.curve.configId, p.platform.standard, p.curveRule.standard, p.allowConfig?.standard]) {
    try {
      new PublicKey(k)
    } catch {
      return `pricing carries a bad address: ${k}`
    }
  }
  return null
}

/** The pool as it reads the instant the initialize lands. */
export function freshView(p: StonkPricing, mint: PublicKey, creator: PublicKey): PoolView {
  const quote = new PublicKey(p.quote.mint)
  const poolId = poolIdFor(mint, quote)
  const raw = {
    virtualA: new BN(p.curve.derived.virtualA),
    virtualB: new BN(p.curve.derived.virtualB),
    realA: new BN(0),
    realB: new BN(0),
    totalSellA: new BN(p.curve.totalSellA),
    totalFundRaisingB: new BN(p.raise.raw),
    supply: new BN(p.curve.supply),
  }
  return {
    poolId,
    mintA: mint,
    mintB: quote,
    decimalsA: p.curve.baseDecimals,
    decimalsB: p.quote.decimals,
    tokenProgramA: TOKEN_2022_PROGRAM_ID,
    tokenProgramB: new PublicKey(p.quote.tokenProgram),
    vaultA: getPdaLaunchpadVaultId(LAUNCHLAB_PROGRAM, poolId, mint).publicKey,
    vaultB: getPdaLaunchpadVaultId(LAUNCHLAB_PROGRAM, poolId, quote).publicKey,
    creator,
    platformId: new PublicKey(p.platform.standard),
    configId: new PublicKey(p.curve.configId),
    status: 0,
    virtualA: BigInt(p.curve.derived.virtualA),
    virtualB: BigInt(p.curve.derived.virtualB),
    realA: 0n,
    realB: 0n,
    totalSellA: BigInt(p.curve.totalSellA),
    totalFundRaisingB: BigInt(p.raise.raw),
    supply: BigInt(p.curve.supply),
    quoteIsSol: quote.equals(WSOL),
    raw: raw as unknown as PoolView['raw'],
  }
}

/** Lamports a dev buy of `percent` of supply costs on a fresh pool (bisection on the curve maths). */
export function devBuyForPercent(view: PoolView, fees: FeeConfig, percent: number): bigint | null {
  if (!(percent > 0 && percent <= DEV_BUY_MAX_PERCENT)) return null
  const target = (view.supply * BigInt(Math.round(percent * 10_000))) / 1_000_000n
  let lo = 1n
  let hi = view.totalFundRaisingB * 4n
  const top = quoteBuy(view, fees, hi)
  if (top === null || top < target) return null
  while (lo < hi) {
    const mid = (lo + hi) / 2n
    const got = quoteBuy(view, fees, mid)
    if (got !== null && got >= target) hi = mid
    else lo = mid + 1n
  }
  return lo
}

export const nameBytes = (s: string) => new TextEncoder().encode(s).length

export function launchProblems(o: { name: string; symbol: string; uri?: string; charityBps: number; legs: Leg[]; pricing: StonkPricing | null }): string[] {
  const p: string[] = []
  const nb = nameBytes(o.name.trim())
  if (nb < 1 || nb > 32) p.push('The name takes 1 to 32 characters.')
  const sb = nameBytes(o.symbol.trim())
  if (sb < 1 || sb > 10) p.push('The ticker takes 1 to 10 characters.')
  if (o.uri !== undefined && (!/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)[:/])\S+$/.test(o.uri) || nameBytes(o.uri) > 200)) p.push('The metadata link must be https and under 200 bytes.')
  p.push(...splitProblems(o.charityBps, o.legs))
  if (!o.pricing) p.push('StonkFun pricing is not loaded yet.')
  else {
    const pp = pricingProblem(o.pricing)
    if (pp) p.push(pp)
  }
  return p
}

/** LaunchLab `InitializeWithToken2022`, standard mode, creator = the vault. Pure, no RPC. */
export function initializeInstruction(spec: Pick<CharityLaunchSpec, 'payer' | 'pricing' | 'name' | 'symbol' | 'uri'>, mint: PublicKey): TransactionInstruction {
  const p = spec.pricing
  const view = freshView(p, mint, vaultPda(mint))
  return initializeWithToken2022(
    LAUNCHLAB_PROGRAM,
    spec.payer,
    view.creator,
    view.configId,
    view.platformId,
    getPdaLaunchpadAuth(LAUNCHLAB_PROGRAM).publicKey,
    view.poolId,
    view.mintA,
    view.mintB,
    view.vaultA,
    view.vaultB,
    view.tokenProgramB,
    p.curve.baseDecimals,
    spec.name.trim(),
    spec.symbol.trim(),
    spec.uri,
    { type: 'ConstantCurve', totalSellA: new BN(p.curve.totalSellA), migrateType: 'cpmm', supply: new BN(p.curve.supply), totalFundRaisingB: new BN(p.raise.raw) },
    new BN(0),
    new BN(0),
    new BN(0),
    0,
    undefined,
    new PublicKey(p.allowConfig.standard),
    new PublicKey(p.curveRule.standard),
  )
}

export type LaunchPlan = {
  mint: PublicKey
  vault: PublicKey
  poolId: PublicKey
  /** tx 1 (register) and tx 2 (launch + dev buy), without blockhash/fee payer. */
  registerIxs: TransactionInstruction[]
  launchIxs: TransactionInstruction[]
  /** register + launch + dev buy in ONE transaction: preferred whenever it fits (no window to grief). */
  atomicIxs: TransactionInstruction[]
  devBuyTokens: bigint | null
}

export function planCharityLaunch(spec: CharityLaunchSpec, mint: Keypair, fees: FeeConfig, priorityMicroLamports = 200_000): LaunchPlan {
  const problems = launchProblems(spec)
  if (problems.length) throw new Error(problems.join(' '))
  const vault = vaultPda(mint.publicKey)
  const view = freshView(spec.pricing, mint.publicKey, vault)
  const cu = (units: number) => [ComputeBudgetProgram.setComputeUnitLimit({ units }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priorityMicroLamports })]
  const launchIxs: TransactionInstruction[] = [...cu(spec.devBuy > 0n ? 400_000 : 250_000), initializeInstruction(spec, mint.publicKey)]
  let devBuyTokens: bigint | null = null
  if (spec.devBuy > 0n) {
    devBuyTokens = quoteBuy(view, fees, spec.devBuy)
    // floored at zero on purpose: the pool is created in this very transaction, nothing trades first
    launchIxs.push(...buyInstructions(spec.payer, view, spec.devBuy, 0n))
  }
  const reg = registerIx({ payer: spec.payer, mint: mint.publicKey, configId: spec.configId, charityBps: spec.charityBps, legs: spec.legs, quoteMint: new PublicKey(spec.pricing.quote.mint) })
  const atomicIxs = [...cu(spec.devBuy > 0n ? 450_000 : 300_000), reg, ...launchIxs.slice(2)]
  return {
    mint: mint.publicKey,
    vault,
    poolId: view.poolId,
    registerIxs: [...cu(60_000), reg],
    launchIxs,
    atomicIxs,
    devBuyTokens,
  }
}

export const TX_LIMIT = 1232
/** Headroom kept under the wire limit (a wallet may add its own compute-budget or memo bytes). */
export const TX_HEADROOM = 24

/**
 * The transactions to sign, unsigned except by the mint, in SEND ORDER.
 *
 * ⛔⛔ Why one transaction when it fits: between a separate register and launch the mint address is
 * public, and a stranger who sends it even 1 lamport makes LaunchLab's create fail ("already in
 * use", proven on a fork 8 Dec 2026). Atomic leaves no window. Only 3+ extra recipients WITH a dev
 * buy overflow; those go as two and the site retries once on a fresh mint if the second is blocked.
 */
export function compileLaunch(plan: LaunchPlan, payer: PublicKey, mint: Keypair, blockhash: string, luts: AddressLookupTableAccount[]): { mode: 'atomic' | 'two'; txs: VersionedTransaction[]; sizes: number[] } {
  const make = (ixs: TransactionInstruction[]) => {
    const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(luts))
    tx.sign([mint])
    return tx
  }
  // size is measured with both signatures present (the payer's slot is already reserved)
  const atomic = make(plan.atomicIxs)
  const n = atomic.serialize().length
  if (n <= TX_LIMIT - TX_HEADROOM) return { mode: 'atomic', txs: [atomic], sizes: [n] }
  const a = make(plan.registerIxs)
  const b = make(plan.launchIxs)
  const sizes = [a.serialize().length, b.serialize().length]
  if (sizes.some((x) => x > TX_LIMIT - TX_HEADROOM)) throw new Error('This launch does not fit in a Solana transaction. Use a shorter name or fewer recipients.')
  return { mode: 'two', txs: [a, b], sizes }
}
