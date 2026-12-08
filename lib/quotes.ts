/**
 * Will donate.gg's Solana relay take a token AS IS? Its rules (on-chain whitelist + the relay's own
 * checks, read 8 Dec 2026): whitelisted mints (USDC, USDT, PYUSD, USD1, cbBTC), or any mint with NO
 * mint authority and NO freeze authority whose Token-2022 extensions include none of transfer hook,
 * permanent delegate, close authority, default account state, non-transferable, and no transfer fee.
 * Everything else (every stock-type quote) is converted to SOL by the keeper before donating.
 */
import type { AccountInfo, PublicKey } from '@solana/web3.js'
import { ExtensionType, TOKEN_2022_PROGRAM_ID, getExtensionTypes, getTransferFeeConfig, unpackMint } from '@solana/spl-token'

export const RELAY_WHITELIST = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
  'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB', // USD1
  'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij', // cbBTC
])
const BAD = [ExtensionType.TransferHook, ExtensionType.PermanentDelegate, ExtensionType.MintCloseAuthority, ExtensionType.DefaultAccountState, ExtensionType.NonTransferable]

export type QuoteRoute = 'native' | 'direct' | 'convert'

/** How the charity's share of a pair in this quote reaches donate.gg. */
export function quoteRoute(mint: PublicKey, info: AccountInfo<Buffer>): QuoteRoute {
  const k = mint.toBase58()
  if (k === 'So11111111111111111111111111111111111111112') return 'native'
  if (RELAY_WHITELIST.has(k)) return 'direct'
  const m = unpackMint(mint, info, info.owner)
  if (m.mintAuthority || m.freezeAuthority) return 'convert'
  if (info.owner.equals(TOKEN_2022_PROGRAM_ID)) {
    const ext = getExtensionTypes(m.tlvData)
    if (BAD.some((e) => ext.includes(e))) return 'convert'
    const tf = getTransferFeeConfig(m)
    if (tf && (tf.newerTransferFee.transferFeeBasisPoints > 0 || tf.olderTransferFee.transferFeeBasisPoints > 0)) return 'convert'
  }
  return 'direct'
}
