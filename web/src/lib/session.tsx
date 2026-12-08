/**
 * Who the visitor is on the server, shared by the whole shell.
 *
 * ⚠⚠ TWO INDEPENDENT IDENTITIES: a WALLET (who you are on chain: it launches and receives money)
 * and an ACCOUNT on X or GitHub (who you are to a launch that names you as a payee). Neither implies
 * the other, so they connect and sign out separately.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { signOut as apiSignOut, whoAmI, type Identity, type Me } from './identityApi.ts'

export type SessionState = {
  users: Identity[]
  has: (p: Identity['provider']) => Identity | undefined
  providers: Me['providers']
  /** ⚠ Distinct from "nobody is signed in": null before the first answer, false when unreachable. */
  up: boolean | null
  claiming: boolean
  stub: boolean
  refresh: () => Promise<void>
  signOut: (provider?: Identity['provider']) => Promise<void>
}

const Ctx = createContext<SessionState | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [users, setUsers] = useState<Identity[]>([])
  const [providers, setProviders] = useState<Me['providers']>([])
  const [up, setUp] = useState<boolean | null>(null)
  const [claiming, setClaiming] = useState(false)
  const [stub, setStub] = useState(false)

  const refresh = useCallback(async () => {
    const me = await whoAmI()
    if (!me) { setUp(false); setUsers([]); setProviders([]); setClaiming(false); return }
    setUp(true); setUsers(me.users); setProviders(me.providers); setClaiming(me.claiming); setStub(Boolean(me.stub))
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  const signOut = useCallback(async (provider?: Identity['provider']) => {
    await apiSignOut(provider)
    await refresh()
  }, [refresh])

  const value = useMemo<SessionState>(() => ({
    users, providers, up, claiming, stub, refresh, signOut,
    has: (p) => users.find((u) => u.provider === p),
  }), [users, providers, up, claiming, stub, refresh, signOut])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useSession(): SessionState {
  const v = useContext(Ctx)
  if (!v) throw new Error('useSession outside SessionProvider')
  return v
}
