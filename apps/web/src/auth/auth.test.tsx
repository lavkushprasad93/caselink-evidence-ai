import { render, screen, waitFor } from '@testing-library/react'
import type { UserManager } from 'oidc-client-ts'
import { StrictMode, useEffect } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeJwt } from '../test/helpers'
import { AuthProvider } from './AuthProvider'
import { useAuth } from './context'
import { completeSignIn } from './oidc'

function fakeUser(over: Record<string, unknown> = {}) {
  return {
    access_token: fakeJwt({ realm_access: { roles: ['investigator'] } }),
    profile: { sub: 'u-1', preferred_username: 'alice' },
    expired: false,
    state: { returnTo: '/cases/abc' },
    ...over,
  }
}

function fakeManager(over: Record<string, unknown> = {}) {
  return {
    getUser: vi.fn(async () => null),
    signinRedirect: vi.fn(async () => {}),
    signinCallback: vi.fn(async () => fakeUser()),
    signinSilent: vi.fn(async () => fakeUser()),
    signoutRedirect: vi.fn(async () => {}),
    ...over,
  } as unknown as UserManager
}

function Who() {
  const { username, roles } = useAuth()
  return (
    <p>
      signed in as {username} with {roles.join(',')}
    </p>
  )
}

beforeEach(() => window.history.pushState({}, '', '/cases'))

describe('AuthProvider', () => {
  it('sends a visitor with no session to Keycloak, remembering where they were going', async () => {
    window.history.pushState({}, '', '/cases/xyz?tab=docs')
    const mgr = fakeManager()
    render(
      <AuthProvider manager={mgr}>
        <Who />
      </AuthProvider>,
    )
    expect(screen.getByRole('status')).toHaveTextContent(/signing you in/i)
    await waitFor(() => expect(mgr.signinRedirect).toHaveBeenCalled())
    expect(vi.mocked(mgr.signinRedirect).mock.calls[0][0]).toEqual({ state: { returnTo: '/cases/xyz?tab=docs' } })
    expect(screen.queryByText(/signed in as/)).toBeNull()
  })

  it('shows the app when a valid session already exists', async () => {
    const mgr = fakeManager({ getUser: vi.fn(async () => fakeUser()) })
    render(
      <AuthProvider manager={mgr}>
        <Who />
      </AuthProvider>,
    )
    expect(await screen.findByText('signed in as alice with investigator')).toBeInTheDocument()
    expect(mgr.signinRedirect).not.toHaveBeenCalled()
  })

  it('treats an expired session as no session', async () => {
    const mgr = fakeManager({ getUser: vi.fn(async () => fakeUser({ expired: true })) })
    render(
      <AuthProvider manager={mgr}>
        <Who />
      </AuthProvider>,
    )
    await waitFor(() => expect(mgr.signinRedirect).toHaveBeenCalled())
  })

  it('finishes the login exactly once even when React runs the effect twice, then returns to the saved page', async () => {
    window.history.pushState({}, '', '/auth/callback?code=abc&state=xyz')
    const mgr = fakeManager()
    render(
      <StrictMode>
        <AuthProvider manager={mgr}>
          <Who />
        </AuthProvider>
      </StrictMode>,
    )
    expect(await screen.findByText('signed in as alice with investigator')).toBeInTheDocument()
    expect(mgr.signinCallback).toHaveBeenCalledTimes(1)
    expect(window.location.pathname).toBe('/cases/abc')
    expect(window.location.search).toBe('')
  })

  it('shows a clear error, with a way to retry, when the callback fails', async () => {
    window.history.pushState({}, '', '/auth/callback?error=access_denied')
    const mgr = fakeManager({ signinCallback: vi.fn(async () => Promise.reject(new Error('No matching state found'))) })
    render(
      <AuthProvider manager={mgr}>
        <Who />
      </AuthProvider>,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('No matching state found')
    screen.getByRole('button', { name: /try again/i }).click()
    await waitFor(() => expect(mgr.signinRedirect).toHaveBeenCalled())
  })

  it('does not bounce straight back to login after signing out', async () => {
    window.history.pushState({}, '', '/signed-out')
    const mgr = fakeManager()
    render(
      <AuthProvider manager={mgr}>
        <Who />
      </AuthProvider>,
    )
    expect(await screen.findByText(/you have signed out/i)).toBeInTheDocument()
    expect(mgr.signinRedirect).not.toHaveBeenCalled()
  })

  it('refreshes the token silently when it has expired, and fails clearly if that is impossible', async () => {
    const expired = fakeUser({ expired: true, access_token: 'old' })
    const fresh = fakeUser({ access_token: 'new' })
    const mgr = fakeManager({ getUser: vi.fn().mockResolvedValueOnce(fakeUser()).mockResolvedValue(expired), signinSilent: vi.fn(async () => fresh) })
    const held: { getToken?: () => Promise<string> } = {}
    function Grab() {
      const { getAccessToken } = useAuth()
      useEffect(() => {
        held.getToken = getAccessToken
      })
      return null
    }
    render(
      <AuthProvider manager={mgr}>
        <Grab />
      </AuthProvider>,
    )
    await waitFor(() => expect(held.getToken).toBeDefined())
    await waitFor(async () => expect(await held.getToken!()).toBe('new'))
    vi.mocked(mgr.signinSilent).mockResolvedValue(null)
    await expect(held.getToken!()).rejects.toThrow(/session has ended/i)
  })

  it('signs out through Keycloak', async () => {
    const mgr = fakeManager({ getUser: vi.fn(async () => fakeUser()) })
    function Out() {
      const { logout } = useAuth()
      return <button onClick={() => void logout()}>out</button>
    }
    render(
      <AuthProvider manager={mgr}>
        <Out />
      </AuthProvider>,
    )
    ;(await screen.findByRole('button', { name: 'out' })).click()
    await waitFor(() => expect(mgr.signoutRedirect).toHaveBeenCalled())
  })
})

describe('completeSignIn', () => {
  it('shares one in-flight exchange per manager and rejects when no user comes back', async () => {
    const mgr = fakeManager({ signinCallback: vi.fn(async () => undefined) })
    const first = completeSignIn(mgr).catch((e: Error) => e.message)
    const second = completeSignIn(mgr).catch((e: Error) => e.message)
    expect(await first).toMatch(/did not return a user/i)
    expect(await second).toMatch(/did not return a user/i)
    expect(mgr.signinCallback).toHaveBeenCalledTimes(1)
  })
})
