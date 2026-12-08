import { useEffect, useState } from 'react'
import { imageFromMetadata, resolveImage } from '../lib/logo.ts'

/**
 * A token's image, or a clean stand-in.
 *
 * ⛔⛔ A token's metadata is whatever its creator published: missing, dead, slow or not an image.
 * Every one of those ends in the site's mark, because a broken image icon reads as a broken site.
 * `uri` is the metadata JSON link (resolved to its `image`); `src` is an image link directly.
 *
 * 🔴 NOT `loading="lazy"`: in a card grid Chrome decided before layout that the images were off
 * screen and never requested them.
 */
export function TokenImage({ uri, src: direct, symbol, className }: { uri?: string; src?: string; symbol?: string; className?: string }) {
  const [img, setImg] = useState<string | null>(() => (direct ? resolveImage(direct) : null))
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
    if (direct) { setImg(resolveImage(direct)); return }
    setImg(null)
    if (!uri) return
    let live = true
    void imageFromMetadata(uri).then((u) => { if (live) setImg(u) })
    return () => { live = false }
  }, [uri, direct])

  if (failed || !img) {
    return (
      <span className={`timg timg--fallback ${className ?? ''}`} aria-hidden="true">
        <img src="/mark-white.png" alt="" />
      </span>
    )
  }
  return (
    <img className={`timg ${className ?? ''}`} src={img} alt={symbol ? `${symbol} logo` : ''} loading="eager" decoding="async"
      onError={() => setFailed(true)} />
  )
}
