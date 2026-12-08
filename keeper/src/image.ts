/**
 * Copies a token's image into OUR logo store, so the site never depends on somebody else's image
 * host staying up (StonkFun's metadata points at Irys / IPFS / blob stores).
 *
 * ⛔ ipfs.io answers 403 to servers since Oct 2026: ipfs:// and ipfs.io links go through gateways
 * that serve. ⛔ Magic bytes decide the type (no SVG: it can carry script on the wallet origin).
 * ⭐ Content addressed: the same image always lands at the same URL.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const GATEWAYS = ['https://gateway.pinata.cloud/ipfs/', 'https://ipfs.filebase.io/ipfs/', 'https://dweb.link/ipfs/']
const MAX = 4 * 1024 * 1024

/** Every URL worth trying for a uri, in order. */
export function candidates(uri: string): string[] {
  const u = uri.trim()
  const cid = /^ipfs:\/\/(?:ipfs\/)?(.+)$/.exec(u)?.[1] ?? /^https?:\/\/[^/]+\/ipfs\/(.+)$/.exec(u)?.[1]
  if (cid) return [...(u.startsWith('https://') && !/ipfs\.io\//.test(u) ? [u] : []), ...GATEWAYS.map((g) => g + cid)]
  if (/^ar:\/\//.test(u)) return [`https://arweave.net/${u.slice(5)}`]
  // https anywhere; plain http only for a local fork stack
  return /^https:\/\//.test(u) || /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u) ? [u] : []
}

async function fetchFirst(uri: string, ms: number): Promise<Buffer | null> {
  for (const url of candidates(uri)) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { accept: '*/*' } })
      if (!r.ok) continue
      const b = Buffer.from(await r.arrayBuffer())
      if (b.length > 0 && b.length <= MAX) return b
    } catch { /* next */ }
  }
  return null
}

const KINDS: [string, (b: Buffer) => boolean][] = [
  ['png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['jpg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['gif', (b) => b.subarray(0, 6).toString('ascii').startsWith('GIF8')],
  ['webp', (b) => b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP'],
  ['avif', (b) => b.subarray(4, 8).toString('ascii') === 'ftyp' && b.subarray(8, 12).toString('ascii').startsWith('avif')],
]

/** metadata uri → our https URL for its image, or null (the site then shows the bundled logo). */
export async function copyTokenImage(metadataUri: string, o: { dir: string; publicBase: string; ms?: number }): Promise<{ url: string; source: string } | null> {
  const ms = o.ms ?? 8000
  const metaBytes = await fetchFirst(metadataUri, ms)
  if (!metaBytes) return null
  let image = ''
  try {
    const doc = JSON.parse(metaBytes.toString('utf8'))
    image = typeof doc?.image === 'string' ? doc.image : ''
  } catch {
    return null
  }
  if (!image) return null
  const bytes = await fetchFirst(image, ms)
  if (!bytes) return null
  const kind = KINDS.find(([, m]) => m(bytes))
  if (!kind) return null
  const name = `${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}.${kind[0]}`
  mkdirSync(o.dir, { recursive: true })
  const path = join(o.dir, name)
  let exists = false
  try { exists = statSync(path).size === bytes.length } catch { exists = false }
  if (!exists) writeFileSync(path, bytes, { mode: 0o644 })
  return { url: `${o.publicBase}/${name}`, source: image }
}
