import type { UserManager } from 'oidc-client-ts'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Notice } from '../components/ui'
import { AuthContext, type AuthValue } from './context'
import { CALLBACK_PATH, SIGNED_OUT_PATH, completeSignIn, createUserManager } from './oidc'
import { realmRoles } from './roles'

type State =
  | { status: 'loading' }
  | { status: 'signed-out' }
  | { status: 'error'; message: string }
  | { status: 'authenticated'; username: string; roles: string[] }

let defaultManager: UserManager | null = null
const getDefaultManager = () => (defaultManager ??= createUserManager())

export function AuthProvider({ manager, children }: { manager?: UserManager; children: ReactNode }) {
  const mgr = manager ?? getDefaultManager()
  const [state, setState] = useState<State>({ status: 'loading' })

  useEffect(() => {
    let cancelled = false
    const set = (s: State) => {
      if (!cancelled) setState(s)
    }
    const fromUser = (user: { access_token: string; profile: { preferred_username?: string; sub: string } }): State => ({
      status: 'authenticated',
      username: user.profile.preferred_username ?? user.profile.sub,
      roles: realmRoles(user.access_token),
    })

    void (async () => {
      try {
        const path = window.location.pathname
        if (path === CALLBACK_PATH) {
          const user = await completeSignIn(mgr)
          const returnTo = (user.state as { returnTo?: string } | undefined)?.returnTo ?? '/'
          window.history.replaceState({}, '', returnTo)
          set(fromUser(user))
        } else if (path === SIGNED_OUT_PATH) {
          set({ status: 'signed-out' })
        } else {
          const existing = await mgr.getUser()
          if (existing && !existing.expired) set(fromUser(existing))
          else await mgr.signinRedirect({ state: { returnTo: path + window.location.search } })
        }
      } catch (e) {
        set({ status: 'error', message: e instanceof Error ? e.message : 'Sign-in failed.' })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [mgr])

  const value = useMemo<AuthValue | null>(() => {
    if (state.status !== 'authenticated') return null
    return {
      username: state.username,
      roles: state.roles,
      getAccessToken: async () => {
        let user = await mgr.getUser()
        if (!user || user.expired) user = await mgr.signinSilent()
        if (!user) throw new Error('Your session has ended. Please sign in again.')
        return user.access_token
      },
      login: () => mgr.signinRedirect({ state: { returnTo: window.location.pathname } }),
      logout: () => mgr.signoutRedirect(),
    }
  }, [state, mgr])

  if (value) return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
  if (state.status === 'signed-out')
    return (
      <main className="mx-auto max-w-md p-10 text-center">
        <h1 className="text-xl font-semibold">You have signed out</h1>
        <p className="mt-2 text-slate-600">Your session on this device has ended.</p>
        <button
          className="mt-6 rounded bg-indigo-700 px-4 py-2 text-white hover:bg-indigo-800"
          onClick={() => void mgr.signinRedirect({ state: { returnTo: '/' } })}
        >
          Sign in again
        </button>
      </main>
    )
  if (state.status === 'error')
    return (
      <main className="mx-auto max-w-md p-10">
        <Notice kind="error" title="Could not sign you in">
          {state.message}
        </Notice>
        <button
          className="mt-4 rounded bg-indigo-700 px-4 py-2 text-white hover:bg-indigo-800"
          onClick={() => void mgr.signinRedirect({ state: { returnTo: '/' } })}
        >
          Try again
        </button>
      </main>
    )
  return (
    <main className="p-10 text-center text-slate-600" role="status">
      Signing you in…
    </main>
  )
}
