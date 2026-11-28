import { useState } from 'react'
import { ApiError } from '../api/client'
import { useApi } from '../api/context'
import type { AuditReport } from '../api/types'
import { HashValue, Notice, PageTitle, buttonPrimary } from '../components/ui'

export function AuditPage() {
  const api = useApi()
  const [report, setReport] = useState<AuditReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)

  async function run() {
    setRunning(true)
    setError(null)
    setReport(null)
    try {
      setReport(await api.verifyAudit())
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 403
          ? 'Your account is not allowed to run the audit check.'
          : e instanceof Error
            ? e.message
            : 'The check could not be run.',
      )
    } finally {
      setRunning(false)
    }
  }

  return (
    <>
      <PageTitle title="Audit log check" />
      <p className="mb-4 max-w-2xl text-sm text-slate-600">
        Every action is recorded in a chain, where each entry includes a fingerprint of the one before it. This re-checks the whole chain
        and reports the first entry that was changed, removed or inserted.
      </p>
      <button className={buttonPrimary} onClick={() => void run()} disabled={running}>
        {running ? 'Checking…' : 'Verify the audit log'}
      </button>

      <div className="mt-6 space-y-3" aria-live="polite">
        {error && <Notice kind="error">{error}</Notice>}
        {report?.ok === true && (
          <Notice kind="success" title="The audit chain is intact">
            <p>{typeof report.entries === 'number' ? `${report.entries} entries checked.` : 'All entries checked.'}</p>
            {report.head_hash && (
              <p className="mt-1">
                Latest entry fingerprint: <HashValue value={report.head_hash} label="latest entry fingerprint" />
              </p>
            )}
          </Notice>
        )}
        {report && report.ok !== true && (
          <Notice kind="error" title="The audit chain is NOT intact">
            <p>{report.problem ?? 'The check reported a problem.'}</p>
            {report.first_bad_id != null && <p className="mt-1">First affected entry: {report.first_bad_id}</p>}
          </Notice>
        )}
        {report?.ok === true && (
          <Notice kind="info">
            A valid chain cannot show that the newest entries were removed. Save the fingerprint above somewhere outside this
            system and compare it next time.
          </Notice>
        )}
      </div>
    </>
  )
}
