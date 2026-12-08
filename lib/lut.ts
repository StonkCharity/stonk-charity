/**
 * The launch transaction's address lookup table.
 *
 * ⛔ Why it exists: register can't share the launch tx, and the launch + dev buy alone measured
 * 1187 of 1232 bytes with a 12-char name and a 44-byte URI. A 32-byte name, a 10-byte ticker and
 * our real metadata URL overflow it. Moving the static, non-invoked accounts into a LUT saves ~31
 * bytes each. Program ids that are INVOKED must stay static keys, so they are not here.
 *
 * A pricing answer may name a platform/allowConfig/curveRule that is not in the table (StonkFun can
 * change them): compiling just leaves those as static keys; the size check in the form catches the rest.
 */
import { PublicKey } from '@solana/web3.js'
import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { getPdaLaunchpadAuth, getPdaPlatformVault } from '@raydium-io/raydium-sdk-v2'
import { LAUNCHLAB_PROGRAM } from './launchlab.ts'
import type { StonkPricing } from './stonkfun.ts'
import { configPda } from './charity.ts'

const EVENT_AUTH = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], LAUNCHLAB_PROGRAM)[0]

/** Every address the table should hold for this pricing answer. */
export function lutAddresses(p: StonkPricing): PublicKey[] {
  const platform = new PublicKey(p.platform.standard)
  return [
    getPdaLaunchpadAuth(LAUNCHLAB_PROGRAM).publicKey,
    new PublicKey(p.curve.configId),
    platform,
    new PublicKey(p.allowConfig.standard),
    new PublicKey(p.curveRule.standard),
    EVENT_AUTH,
    NATIVE_MINT,
    getPdaPlatformVault(LAUNCHLAB_PROGRAM, platform, NATIVE_MINT).publicKey,
    TOKEN_2022_PROGRAM_ID,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID,
    configPda(),
  ]
}

/** Upper bound we accept before asking the wallet to sign (the wire limit is 1232). */
export const TX_LIMIT = 1232
