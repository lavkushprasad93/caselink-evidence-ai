import { createContext, useContext } from 'react'

export interface AuthValue {
  username: string
  roles: string[]
  getAccessToken: () => Promise<string>
  login: () => Promise<void>
  logout: () => Promise<void>
}

export const AuthContext = createContext<AuthValue | null>(null)

export function useAuth(): AuthValue {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>')
  return value
}
