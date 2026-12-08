import bs58 from 'bs58'

/**
 * A donate.gg config id is 32 bytes. The directory carries it as EVM-style hex (`0x…`), the program
 * and the API as base58. Both are the same bytes; everything here compares lowercase hex.
 * ⚠ Kept free of @solana/web3.js so it stays cheap to import (and runs under plain Node tests).
 */
export function toConfigHex(id: string): string | null {
  const t = (id ?? '').trim()
  if (/^0x[0-9a-fA-F]{64}$/.test(t)) return t.toLowerCase()
  try {
    const b = bs58.decode(t)
    if (b.length !== 32) return null
    return '0x' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  } catch {
    return null
  }
}

export function toConfigBase58(hex: string): string | null {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) return null
  const bytes = new Uint8Array(32)
  for (let i = 0; i < 32; i++) bytes[i] = parseInt(hex.slice(2 + i * 2, 4 + i * 2), 16)
  return bs58.encode(bytes)
}
