import { Link } from 'react-router-dom'

export function NotFound() {
  return (
    <div className="py-10 text-center">
      <h1 className="text-xl font-semibold">Page not found</h1>
      <p className="mt-2 text-slate-600">That address does not exist.</p>
      <Link to="/cases" className="mt-4 inline-block text-indigo-700 underline">
        Go to your cases
      </Link>
    </div>
  )
}
