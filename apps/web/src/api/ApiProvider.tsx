import { useMemo, type ReactNode } from 'react'
import { useAuth } from '../auth/context'
import { createApi } from './client'
import { ApiContext } from './context'

export function ApiProvider({ children }: { children: ReactNode }) {
  const { getAccessToken, login } = useAuth()
  const api = useMemo(
    () => createApi(getAccessToken, { onUnauthorized: () => void login() }),
    [getAccessToken, login],
  )
  return <ApiContext.Provider value={api}>{children}</ApiContext.Provider>
}
