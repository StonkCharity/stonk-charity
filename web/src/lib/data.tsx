import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { fetchLaunches, type Launch } from './launches.ts'
import { fetchDonations, type DonationScan } from './donations.ts'
import { fetchPairs, type Pair } from './pairs.ts'
import type { Prices } from './money.ts'
import type { QuoteUsd } from './launches.ts'

/**
 * The launch list and the donations register, fetched ONCE for the whole app and shared, so the
 * hero, the cards and the token page can never disagree with each other on screen.
 *
 * ⛔ `failed` is its own state. A list that could not be read renders "could not be read", never
 * "nothing launched yet"; a stale answer (the API's last good read) is shown and marked.
 */
type Data = {
  launches: Launch[]
  solUsd: number | null
  /** USD per whole unit of each launch's quote (SOL pairs use solUsd). */
  quoteUsd: QuoteUsd
  /** solUsd + quoteUsd, for the helpers in money.ts. */
  prices: Prices
  /** Every quote a launch can pair with; null until read (or when the read failed). */
  pairs: Pair[] | null
  loading: boolean
  failed: boolean
  stale: boolean
  refresh: () => void
  donations: DonationScan | null
}

const Ctx = createContext<Data | null>(null)

export function DataProvider({ children }: { children: ReactNode }) {
  const [launches, setLaunches] = useState<Launch[]>([])
  const [solUsd, setSolUsd] = useState<number | null>(null)
  const [quoteUsd, setQuoteUsd] = useState<QuoteUsd>({})
  const [pairs, setPairs] = useState<Pair[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [stale, setStale] = useState(false)
  const [donations, setDonations] = useState<DonationScan | null>(null)

  const refresh = useCallback(() => {
    void (async () => {
      const a = await fetchLaunches()
      if (a) {
        setLaunches(a.launches); setSolUsd(a.solUsd); setQuoteUsd(a.quoteUsd); setStale(a.stale); setFailed(false)
      } else {
        /* ⚠ Keep what we had; only an empty page with no answer is "failed". */
        setFailed(true)
      }
      setLoading(false)
    })()
  }, [])

  useEffect(() => { refresh() }, [refresh])
  /* ⭐ Re-read every 20 s while the tab is visible, so a new launch or a donation appears without a reload. */
  useEffect(() => {
    const id = window.setInterval(() => { if (document.visibilityState === 'visible') refresh() }, 20_000)
    return () => window.clearInterval(id)
  }, [refresh])

  useEffect(() => {
    const load = () => { void fetchDonations().then(setDonations) }
    load()
    const id = window.setInterval(() => { if (document.visibilityState === 'visible') load() }, 60_000)
    return () => window.clearInterval(id)
  }, [])

  /* The pair list: symbols, logos and routes. ⚠ A failed read is retried; until then SOL alone is known. */
  useEffect(() => {
    let live = true
    let t: number | undefined
    const load = (wait: number) => {
      void fetchPairs().then((p) => {
        if (!live) return
        if (p) { setPairs(p); t = window.setTimeout(() => load(30_000), 600_000) }
        else t = window.setTimeout(() => load(Math.min(wait * 2, 120_000)), wait)
      })
    }
    load(15_000)
    return () => { live = false; if (t) window.clearTimeout(t) }
  }, [])

  const prices = useMemo<Prices>(() => ({ solUsd, quoteUsd }), [solUsd, quoteUsd])
  const value = useMemo(() => ({ launches, solUsd, quoteUsd, prices, pairs, loading, failed, stale, refresh, donations }), [launches, solUsd, quoteUsd, prices, pairs, loading, failed, stale, refresh, donations])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useData(): Data {
  const v = useContext(Ctx)
  if (!v) throw new Error('useData outside DataProvider')
  return v
}
