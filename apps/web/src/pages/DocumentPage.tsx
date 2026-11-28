import { Link, useParams } from 'react-router-dom'
import { useApi } from '../api/context'
import { ErrorNotice, HashValue, Loading, Notice, PageTitle, StatusBadge, buttonSecondary } from '../components/ui'
import { formatBytes, formatDateTime } from '../lib/format'
import { useAsync } from '../lib/useAsync'

export function DocumentPage() {
  const { caseId = '', documentId = '' } = useParams()
  const api = useApi()
  const { data, error, loading, reload } = useAsync(() => api.getDocument(caseId, documentId), [api, caseId, documentId])

  if (loading && !data) return <Loading what="Loading the document" />
  if (error) return <ErrorNotice error={error} onRetry={reload} />
  if (!data) return null

  const pipeline = data.stages.filter((s) => !['upload', 'malware_scan', 'hash_and_store'].includes(s.stage))
  const waiting = pipeline.length > 0 && pipeline.every((s) => s.status === 'queued')

  return (
    <>
      <p className="mb-2 text-sm">
        <Link to={`/cases/${caseId}`} className="text-indigo-700 hover:underline">
          ← Back to the case
        </Link>
      </p>
      <PageTitle title={data.original_filename ?? 'Document'}>
        <button className={buttonSecondary} onClick={reload}>
          Refresh status
        </button>
      </PageTitle>

      <section aria-labelledby="details" className="rounded border border-slate-200 bg-white p-6">
        <h2 id="details" className="mb-3 text-lg font-semibold">
          Original file
        </h2>
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
          <dt className="text-slate-500">SHA-256</dt>
          <dd>
            <HashValue value={data.sha256} />
          </dd>
          <dt className="text-slate-500">Size</dt>
          <dd>{formatBytes(data.size_bytes)}</dd>
          <dt className="text-slate-500">Type</dt>
          <dd>{data.content_type ?? '-'}</dd>
          <dt className="text-slate-500">Uploaded</dt>
          <dd>
            {formatDateTime(data.uploaded_at)} by {data.uploaded_by}
          </dd>
          <dt className="text-slate-500">Stored at</dt>
          <dd>
            <code className="break-all font-mono text-xs">{data.storage_uri}</code>
          </dd>
        </dl>
      </section>

      <section aria-labelledby="stages" className="mt-6 rounded border border-slate-200 bg-white p-6">
        <h2 id="stages" className="mb-3 text-lg font-semibold">
          Processing steps
        </h2>
        <ol className="divide-y divide-slate-200">
          {data.stages.map((s) => (
            <li key={s.stage} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span>
                {s.label}
                {s.detail && <span className="ml-2 text-red-800">{s.detail}</span>}
              </span>
              <span className="flex items-center gap-3">
                {s.updated_at && <span className="text-xs text-slate-500">{formatDateTime(s.updated_at)}</span>}
                <StatusBadge status={s.status} />
              </span>
            </li>
          ))}
        </ol>
        {waiting && (
          <div className="mt-4">
            <Notice kind="info">
              The steps after storage run in the background. They stay queued until the processing workers are running.
            </Notice>
          </div>
        )}
      </section>

      <section aria-labelledby="history" className="mt-6 rounded border border-slate-200 bg-white p-6">
        <h2 id="history" className="mb-3 text-lg font-semibold">
          History
        </h2>
        {data.provenance.length === 0 ? (
          <p className="text-sm text-slate-600">No recorded events.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Recorded events for this document</caption>
              <thead className="text-slate-600">
                <tr>
                  <th scope="col" className="py-1 pr-4">When</th>
                  <th scope="col" className="py-1 pr-4">Event</th>
                  <th scope="col" className="py-1 pr-4">By</th>
                  <th scope="col" className="py-1">Tool</th>
                </tr>
              </thead>
              <tbody>
                {data.provenance.map((p, i) => (
                  <tr key={i} className="border-t border-slate-100">
                    <td className="py-1 pr-4">{formatDateTime(p.ts)}</td>
                    <td className="py-1 pr-4">{p.action}</td>
                    <td className="py-1 pr-4">{p.actor}</td>
                    <td className="py-1">{[p.tool, p.tool_version].filter(Boolean).join(' ') || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  )
}
