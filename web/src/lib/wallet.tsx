import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { getWallets } from '@wallet-standard/app'
import type { SolanaSignTransactionFeature, SolanaSignTransactionInput } from '@solana/wallet-standard-features'
import { PublicKey, VersionedTransaction } from '@solana/web3.js'

/**
 * Solana wallets through the Wallet Standard (Phantom, Solflare, Backpack, ...).
 *
 * ⛔⛔ NOT `window.solana` / `window.phantom`. With several extensions installed they fight over one
 * global and whoever loaded last wins, silently picking a wallet FOR the user. The Standard has every
 * wallet register itself and lets the person choose.
 *
 * ⭐ Signing only (`solana:signTransaction`); sending is ours, through /api/rpc, so a launch's two
 * transactions go out in the order the program needs, not in whatever order a wallet picks.
 */
type StdWallet = ReturnType<ReturnType<typeof getWallets>['get']>[number]
type StdAccount = StdWallet['accounts'][number]

export type WalletInfo = { name: string; icon: string; wallet: StdWallet }

const STORAGE_KEY = 'stonkcharity.wallet'
const CHAIN = 'solana:mainnet'

type ConnectFeature = { connect: (input?: { silent?: boolean }) => Promise<{ accounts: readonly StdAccount[] }> }
type DisconnectFeature = { disconnect: () => Promise<void> }
type EventsFeature = { on: (event: 'change', listener: (p: { accounts?: readonly StdAccount[] }) => void) => () => void }

const feature = <T,>(w: StdWallet, name: string): T | undefined => (w.features as Record<string, unknown>)[name] as T | undefined

const usable = (w: StdWallet) =>
  !!feature(w, 'standard:connect') && !!feature(w, 'solana:signTransaction') && w.chains.some((c) => c.startsWith('solana:'))

/** 4001 / "rejected": the person said no. That is an answer, not a failure to work around. */
export const isRejection = (e: unknown) => {
  const x = e as { code?: number; message?: string; name?: string } | null
  return x?.code === 4001 || /reject|denied|declined|cancel/i.test(`${x?.name ?? ''} ${x?.message ?? ''}`)
}

const safeGet = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const safeSet = (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v) } catch { /* private mode */ } }

type Ctx = {
  wallets: WalletInfo[]
  address: string | null
  publicKey: PublicKey | null
  walletName: string | null
  connecting: boolean
  error: string | null
  connect: (w: WalletInfo) => Promise<void>
  disconnect: () => void
  /**
   * Sign every transaction, in ONE prompt when the wallet supports signing several, otherwise one
   * after another. Returns them in the same order. ⚠ The mint's signature is the caller's to keep.
   */
  signTransactions: (txs: VersionedTransaction[]) => Promise<VersionedTransaction[]>
}

const WalletCtx = createContext<Ctx | null>(null)

const pickAccount = (accounts: readonly StdAccount[]) =>
  accounts.find((a) => a.chains.includes(CHAIN)) ?? accounts[0] ?? null

export function WalletProvider({ children }: { children: ReactNode }) {
  const [wallets, setWallets] = useState<WalletInfo[]>([])
  const [active, setActive] = useState<StdWallet | null>(null)
  const [account, setAccount] = useState<StdAccount | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const api = getWallets()
    const sync = () => setWallets(api.get().filter(usable).map((w) => ({ name: w.name, icon: w.icon, wallet: w })))
    sync()
    const offR = api.on('register', sync)
    const offU = api.on('unregister', sync)
    return () => { offR(); offU() }
  }, [])

  /* ⛔⛔ The change listener is tracked so it can be removed: one per connect, never stacked. */
  const detach = useRef<(() => void) | null>(null)
  const attach = useCallback((w: StdWallet) => {
    detach.current?.()
    const ev = feature<EventsFeature>(w, 'standard:events')
    if (!ev) { detach.current = null; return }
    const off = ev.on('change', (p) => {
      if (!p.accounts) return
      const a = pickAccount(p.accounts)
      /* ⚠ No accounts means the person disconnected IN THE WALLET. */
      if (!a) { setAccount(null); setActive(null); safeSet(STORAGE_KEY, null) } else setAccount(a)
    })
    detach.current = () => { off(); detach.current = null }
  }, [])

  const connect = useCallback(async (info: WalletInfo) => {
    setConnecting(true)
    setError(null)
    try {
      const c = feature<ConnectFeature>(info.wallet, 'standard:connect')!
      const { accounts } = await c.connect()
      const a = pickAccount(accounts.length ? accounts : info.wallet.accounts)
      if (!a) throw new Error('The wallet did not share an account.')
      setActive(info.wallet)
      setAccount(a)
      attach(info.wallet)
      safeSet(STORAGE_KEY, info.name)
    } catch (e) {
      setError(isRejection(e) ? null : (e as Error)?.message || 'Could not connect')
    } finally {
      setConnecting(false)
    }
  }, [attach])

  /* Reconnect silently to the wallet last used. ⛔ Never a prompt on page load. */
  useEffect(() => {
    const name = safeGet(STORAGE_KEY)
    if (!name || account) return
    const w = wallets.find((x) => x.name === name)
    if (!w) return
    void (async () => {
      try {
        const c = feature<ConnectFeature>(w.wallet, 'standard:connect')!
        const { accounts } = await c.connect({ silent: true })
        const a = pickAccount(accounts)
        if (!a) return
        setActive(w.wallet); setAccount(a); attach(w.wallet)
      } catch { /* not authorised any more: stays disconnected */ }
    })()
  }, [wallets, account, attach])

  const disconnect = useCallback(() => {
    const w = active
    detach.current?.()
    setActive(null); setAccount(null)
    safeSet(STORAGE_KEY, null)
    if (w) void feature<DisconnectFeature>(w, 'standard:disconnect')?.disconnect().catch(() => {})
  }, [active])

  const signTransactions = useCallback(async (txs: VersionedTransaction[]) => {
    if (!active || !account) throw new Error('Connect a wallet first.')
    const f = feature<SolanaSignTransactionFeature['solana:signTransaction']>(active, 'solana:signTransaction')
    if (!f) throw new Error('This wallet cannot sign Solana transactions.')
    if (!f.supportedTransactionVersions.includes(0)) throw new Error('This wallet cannot sign versioned transactions, which a launch needs.')
    const input = (tx: VersionedTransaction): SolanaSignTransactionInput => ({ account, transaction: tx.serialize(), chain: CHAIN })
    const back = (o: { signedTransaction: Uint8Array }) => VersionedTransaction.deserialize(o.signedTransaction)
    if (txs.length > 1) {
      try {
        const out = await f.signTransaction(...txs.map(input))
        if (out.length === txs.length) return out.map(back)
      } catch (e) {
        if (isRejection(e)) throw e
        /* ⚠ A wallet that refuses several at once: fall through to one at a time. */
      }
    }
    const out: VersionedTransaction[] = []
    for (const tx of txs) {
      const [o] = await f.signTransaction(input(tx))
      if (!o) throw new Error('The wallet returned nothing to send.')
      out.push(back(o))
    }
    return out
  }, [active, account])

  const publicKey = useMemo(() => {
    if (!account) return null
    try { return new PublicKey(account.publicKey) } catch { return null }
  }, [account])

  const value: Ctx = {
    wallets, address: publicKey?.toBase58() ?? null, publicKey, walletName: active?.name ?? null,
    connecting, error, connect, disconnect, signTransactions,
  }
  return <WalletCtx.Provider value={value}>{children}</WalletCtx.Provider>
}

export function useWallet(): Ctx {
  const c = useContext(WalletCtx)
  if (!c) throw new Error('useWallet outside WalletProvider')
  return c
}

/** Where to get a wallet when none registered itself. */
export const INSTALL_LINKS = [
  { name: 'Phantom', url: 'https://phantom.com/download' },
  { name: 'Solflare', url: 'https://solflare.com/download' },
  { name: 'Backpack', url: 'https://backpack.app/download' },
] as const
