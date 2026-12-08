/**
 * Rendering a token's image from its metadata.
 *
 * A token's metadata URI is a JSON document (Metaplex shape) whose `image` is the picture. Ours are
 * served from /logos; a stranger's can be anywhere, slow, dead or not JSON at all. Every failure ends
 * in the site's mark, never a broken image.
 *
 * ⛔ ipfs.io and most public gateways refuse non-browser image requests now; Pinata's gateway serves.
 */
const GATEWAYS = ['https://gateway.pinata.cloud/ipfs/'] as const
export const GATEWAY_COUNT = GATEWAYS.length

/** Our own logo store, on any of our hosts, is loaded same-origin (the dev server proxies /logos). */
// ⛔ The local hosts exist in DEV builds only: deploy.sh refuses any production bundle naming one.
// Vite folds `import.meta.env.DEV` to a constant, so production drops the local hosts entirely;
// under plain node (tests) import.meta.env is undefined and this is false.
const DEV = import.meta.env?.DEV === true
const OWN_HOSTS = new Set(['stonkcharity.xyz', 'www.stonkcharity.xyz', ...(DEV ? ['127.0.0.1', 'localhost'] : [])])
function sameOriginLogo(v: string): string | null {
  try {
    const u = new URL(v)
    return OWN_HOSTS.has(u.hostname) && /^\/logos\/[0-9a-f]{32}\.(png|jpg|gif|webp|avif|json)$/.test(u.pathname) ? u.pathname : null
  } catch {
    return null
  }
}

export function resolveImage(uri: string | undefined | null, gateway = 0): string | null {
  const v = (uri ?? '').trim()
  if (!v) return null
  const own = sameOriginLogo(v)
  if (own) return own
  if (v.startsWith('ipfs://')) return GATEWAYS[Math.min(gateway, GATEWAYS.length - 1)] + v.slice('ipfs://'.length)
  if (/^https?:\/\//i.test(v)) return v
  if (v.startsWith('/logos/')) return v
  /* ⛔ Anything else (a bare CID, `javascript:`, a relative path) is not rendered. */
  return null
}

/** Our own logo store: an image URL is safe to show without fetching any JSON. */
export const isImageUrl = (u: string) => /\.(png|jpe?g|gif|webp|avif)(\?.*)?$/i.test(u)

const imageCache = new Map<string, Promise<string | null>>()

/** The `image` field of a metadata JSON at `uri`, or the uri itself when it already is an image. */
export function imageFromMetadata(uri: string): Promise<string | null> {
  const src = resolveImage(uri)
  if (!src) return Promise.resolve(null)
  if (isImageUrl(src)) return Promise.resolve(src)
  let p = imageCache.get(src)
  if (!p) {
    p = fetch(src, { signal: AbortSignal.timeout(8000) })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => (j && typeof j.image === 'string' ? resolveImage(j.image) : null))
      .catch(() => null)
    imageCache.set(src, p)
  }
  return p
}
