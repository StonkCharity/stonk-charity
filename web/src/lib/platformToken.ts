import { useEffect, useState } from 'react'
import { useSite } from './site.tsx'
import { rpc } from './rpc.ts'
import type { PlatformView } from './platform.ts'

/**
 * Our own token's live figures, read from its pool every 30 s while a page shows it.
 * `undefined` = not read yet, `null` = the read failed or found no pool (render a dash).
 */
export function usePlatformToken(): PlatformView | null | undefined {
  const { token } = useSite()
  const [view, setView] = useState<PlatformView | null | undefined>(undefined)
  const key = token?.mint ?? ''
  useEffect(() => {
    if (!key) { setView(undefined); return }
    let live = true
    const read = () => {
      void (async () => {
        try {
          const { readPlatform } = await import('./platform.ts')
          const v = await readPlatform(rpc(), key, token?.pool ?? '')
          if (live) setView(v)
        } catch {
          if (live) setView((prev) => (prev === undefined ? null : prev))
        }
      })()
    }
    read()
    const id = window.setInterval(read, 30_000)
    return () => { live = false; window.clearInterval(id) }
  }, [key])
  return view
}
