import { Link } from 'react-router-dom'
import { useApi } from '../api/context'
import { ErrorNotice, Loading, PageTitle, buttonPrimary } from '../components/ui'
import { formatDateTime } from '../lib/format'
import { useAsync } from '../lib/useAsync'

export function CaseList() {
  const api = useApi()
  const { data, error, loading, reload } = useAsync(() => api.listCases(), [api])

  return (
    <>
      <PageTitle title="Cases">
        <Link to="/cases/new" className={buttonPrimary}>
          New case
        </Link>
      </PageTitle>
      {loading && <Loading what="Loading your cases" />}
      {error && <ErrorNotice error={error} onRetry={reload} />}
      {data && data.length === 0 && (
        <div className="rounded border border-dashed border-slate-300 bg-white p-8 text-center">
          <p className="font-medium">You have no cases yet</p>
          <p className="mt-1 text-sm text-slate-600">Create a case, then upload an FIR to it.</p>
        </div>
      )}
      {data && data.length > 0 && (
        <div className="overflow-x-auto rounded border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Cases you can access</caption>
            <thead className="bg-slate-100 text-slate-700">
              <tr>
                <th scope="col" className="px-4 py-2">Case</th>
                <th scope="col" className="px-4 py-2">Your role</th>
                <th scope="col" className="px-4 py-2">Documents</th>
                <th scope="col" className="px-4 py-2">Created</th>
              </tr>
            </thead>
            <tbody>
              {data.map((c) => (
                <tr key={c.id} className="border-t border-slate-200">
                  <td className="px-4 py-2">
                    <Link className="font-medium text-indigo-700 hover:underline" to={`/cases/${c.id}`}>
                      {c.title}
                    </Link>
                  </td>
                  <td className="px-4 py-2 capitalize">{c.my_role}</td>
                  <td className="px-4 py-2">{c.document_count}</td>
                  <td className="px-4 py-2">{formatDateTime(c.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
