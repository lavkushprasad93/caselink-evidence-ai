import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useApi } from '../api/context'
import { Notice, PageTitle, buttonPrimary } from '../components/ui'

export function NewCase() {
  const api = useApi()
  const navigate = useNavigate()
  const [title, setTitle] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const trimmed = title.trim()

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!trimmed) return setError('Enter a title for the case.')
    setSaving(true)
    setError(null)
    try {
      const created = await api.createCase(trimmed)
      navigate(`/cases/${created.id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the case.')
      setSaving(false)
    }
  }

  return (
    <>
      <PageTitle title="New case" />
      <form onSubmit={(e) => void submit(e)} className="max-w-lg space-y-4 rounded border border-slate-200 bg-white p-6" noValidate>
        <div>
          <label htmlFor="case-title" className="block text-sm font-medium">
            Case title
          </label>
          <input
            id="case-title"
            className="mt-1 w-full rounded border border-slate-300 px-3 py-2"
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            aria-describedby="case-title-help"
            aria-invalid={error ? true : undefined}
            autoFocus
          />
          <p id="case-title-help" className="mt-1 text-xs text-slate-500">
            Up to 200 characters. You will be the first member of this case.
          </p>
        </div>
        {error && <Notice kind="error">{error}</Notice>}
        <div className="flex items-center gap-3">
          <button type="submit" className={buttonPrimary} disabled={saving}>
            {saving ? 'Creating…' : 'Create case'}
          </button>
          <Link to="/cases" className="text-sm text-slate-600 hover:underline">
            Cancel
          </Link>
        </div>
      </form>
    </>
  )
}
