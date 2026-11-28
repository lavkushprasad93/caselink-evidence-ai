import { Link, useParams } from 'react-router-dom'
import { useApi } from '../api/context'
import { ErrorNotice, HashValue, Loading, PageTitle } from '../components/ui'
import { formatBytes, formatDateTime } from '../lib/format'
import { useAsync } from '../lib/useAsync'
import { UploadPanel } from './UploadPanel'

export function CaseDetail() {
  const { caseId = '' } = useParams()
  const api = useApi()
  const theCase = useAsync(() => api.getCase(caseId), [api, caseId])
  const docs = useAsync(() => api.listDocuments(caseId), [api, caseId])

  // Full-page loader only on the first load. While refreshing after an upload the page (and the
  // upload panel's success message) must stay on screen.
  if (theCase.loading && !theCase.data) return <Loading what="Loading the case" />
  if (theCase.error) return <ErrorNotice error={theCase.error} onRetry={theCase.reload} />
  if (!theCase.data) return null
  const c = theCase.data

  return (
    <>
      <p className="mb-2 text-sm">
        <Link to="/cases" className="text-indigo-700 hover:underline">
          ← All cases
        </Link>
      </p>
      <PageTitle title={c.title} />
      <p className="-mt-4 mb-6 text-sm text-slate-600">
        Your role: <span className="capitalize">{c.my_role}</span> · Created {formatDateTime(c.created_at)}
      </p>

      <UploadPanel
        caseId={caseId}
        onUploaded={() => {
          docs.reload()
          theCase.reload()
        }}
      />

      <h2 className="mb-3 mt-8 text-lg font-semibold">Documents ({c.document_count})</h2>
      {docs.loading && !docs.data && <Loading what="Loading documents" />}
      {docs.error && <ErrorNotice error={docs.error} onRetry={docs.reload} />}
      {docs.data && docs.data.length === 0 && (
        <p className="rounded border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-600">
          No documents yet. Upload an FIR above.
        </p>
      )}
      {docs.data && docs.data.length > 0 && (
        <div className="overflow-x-auto rounded border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Documents in this case</caption>
            <thead className="bg-slate-100 text-slate-700">
              <tr>
                <th scope="col" className="px-4 py-2">File</th>
                <th scope="col" className="px-4 py-2">SHA-256</th>
                <th scope="col" className="px-4 py-2">Size</th>
                <th scope="col" className="px-4 py-2">Uploaded</th>
              </tr>
            </thead>
            <tbody>
              {docs.data.map((d) => (
                <tr key={d.id} className="border-t border-slate-200 align-top">
                  <td className="px-4 py-2">
                    <Link className="font-medium text-indigo-700 hover:underline" to={`/cases/${caseId}/documents/${d.id}`}>
                      {d.original_filename ?? d.id}
                    </Link>
                  </td>
                  <td className="px-4 py-2">
                    <HashValue value={d.sha256} short />
                  </td>
                  <td className="px-4 py-2">{formatBytes(d.size_bytes)}</td>
                  <td className="px-4 py-2">{formatDateTime(d.uploaded_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
