import { NavLink, Outlet } from 'react-router-dom'
import { useAuth } from '../auth/context'

const link = ({ isActive }: { isActive: boolean }) =>
  `rounded px-3 py-1.5 text-sm ${isActive ? 'bg-slate-700 text-white' : 'text-slate-200 hover:bg-slate-800'}`

export function Layout() {
  const { username, roles, logout } = useAuth()
  const canSeeAudit = roles.includes('auditor') || roles.includes('admin')
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="bg-slate-900 text-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-4 px-4 py-3">
          <span className="font-semibold tracking-tight">CaseLink Evidence AI</span>
          <nav aria-label="Main" className="flex gap-1">
            <NavLink to="/cases" className={link}>
              Cases
            </NavLink>
            {canSeeAudit && (
              <NavLink to="/audit" className={link}>
                Audit
              </NavLink>
            )}
          </nav>
          <div className="ml-auto flex items-center gap-3 text-sm">
            <span title={roles.join(', ')}>
              {username}
              {roles.length > 0 && <span className="ml-2 text-slate-400">({roles.filter((r) => !r.startsWith('default-') && r !== 'offline_access' && r !== 'uma_authorization').join(', ')})</span>}
            </span>
            <button className="rounded border border-slate-600 px-3 py-1 hover:bg-slate-800" onClick={() => void logout()}>
              Sign out
            </button>
          </div>
        </div>
        <p className="bg-amber-100 px-4 py-1 text-center text-xs text-amber-900">
          Prototype: synthetic data only. Do not upload real FIRs or evidence.
        </p>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8">
        <Outlet />
      </main>
    </div>
  )
}
