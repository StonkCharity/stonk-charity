import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { CLOSED, POLL_CLOSED_MS, POLL_OPEN_MS, fetchSite, type SiteState } from './siteState.ts'

/** The React half of lib/siteState.ts (kept apart so its rules run under plain Node tests). */
export { isPlatformToken, type SiteState, type SiteToken } from './siteState.ts'

const Ctx = createContext<SiteState>(CLOSED)

export function SiteProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SiteState>(CLOSED)
  useEffect(() => {
    let live = true
    let timer: number | undefined
    const tick = () => {
      /* ⚠ Block-bodied: an effect that returns a promise renders a blank page in React 19. */
      void (async () => {
        const next = await fetchSite()
        if (!live) return
        /* ⛔ Only a real answer changes the state; a failed read keeps the last answer (closed before any). */
        if (next) setState((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
        const open = next ? next.launchOpen && next.token !== null : false
        timer = window.setTimeout(tick, open ? POLL_OPEN_MS : POLL_CLOSED_MS)
      })()
    }
    tick()
    return () => { live = false; if (timer) window.clearTimeout(timer) }
  }, [])
  return <Ctx.Provider value={state}>{children}</Ctx.Provider>
}

export const useSite = () => useContext(Ctx)
