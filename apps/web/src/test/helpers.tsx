import { render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { vi } from 'vitest'
import { ApiContext } from '../api/context'
import type { Api } from '../api/client'
import { AuthContext, type AuthValue } from '../auth/context'

export function fakeJwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) =>
    btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o))))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
  return `${b64({ alg: 'RS256' })}.${b64(payload)}.sig`
}

export function fakeApi(overrides: Partial<Record<keyof Api, unknown>> = {}): Api {
  const never = () => new Promise(() => {})
  return {
    listCases: vi.fn(never),
    createCase: vi.fn(never),
    getCase: vi.fn(never),
    listDocuments: vi.fn(never),
    getDocument: vi.fn(never),
    verifyAudit: vi.fn(never),
    uploadDocument: vi.fn(never),
    ...overrides,
  } as unknown as Api
}

export function fakeAuth(roles = ['investigator'], username = 'alice'): AuthValue {
  return {
    username,
    roles,
    getAccessToken: vi.fn(async () => 'token'),
    login: vi.fn(async () => {}),
    logout: vi.fn(async () => {}),
  }
}

/** Render a page at `path`, matching it against `route`, with a fake API and sign-in. */
export function renderAt(ui: ReactElement, opts: { path?: string; route?: string; api?: Api; auth?: AuthValue } = {}) {
  const api = opts.api ?? fakeApi()
  const auth = opts.auth ?? fakeAuth()
  const view = render(
    <AuthContext.Provider value={auth}>
      <ApiContext.Provider value={api}>
        <MemoryRouter initialEntries={[opts.path ?? '/']}>
          <Routes>
            <Route path={opts.route ?? '*'} element={ui} />
            <Route path="*" element={<p>navigated elsewhere</p>} />
          </Routes>
        </MemoryRouter>
      </ApiContext.Provider>
    </AuthContext.Provider>,
  )
  return { ...view, api, auth }
}
