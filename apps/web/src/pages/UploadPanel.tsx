import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../api/client'
import { useApi } from '../api/context'
import type { UploadResult } from '../api/types'
import { HashValue, Notice, buttonPrimary } from '../components/ui'
import { ACCEPTED_EXTENSIONS, MAX_UPLOAD_BYTES } from '../config'
import { formatBytes } from '../lib/format'
import { sha256Hex } from '../lib/hash'

type Phase = 'idle' | 'uploading' | 'processing' | 'done' | 'error'

function extensionOk(name: string) {
  const dot = name.lastIndexOf('.')
  return dot >= 0 && ACCEPTED_EXTENSIONS.includes(name.slice(dot).toLowerCase())
}

export function UploadPanel({ caseId, onUploaded }: { caseId: string; onUploaded: () => void }) {
  const api = useApi()
  const [file, setFile] = useState<File | null>(null)
  const [localHash, setLocalHash] = useState<string | null | 'computing'>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState(0)
  const [result, setResult] = useState<UploadResult | null>(null)
  const [error, setError] = useState<ApiError | Error | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const latest = useRef(0)

  function choose(selected: File | undefined) {
    setPhase('idle')
    setResult(null)
    setError(null)
    setProgress(0)
    latest.current++ // forget any fingerprint still being calculated for a previous choice
    if (!selected) {
      setFile(null)
      setProblem(null)
      return
    }
    if (!extensionOk(selected.name)) {
      setFile(null)
      return setProblem(`Unsupported file type. Allowed: ${ACCEPTED_EXTENSIONS.join(', ')}.`)
    }
    if (selected.size === 0) {
      setFile(null)
      return setProblem('That file is empty.')
    }
    if (selected.size > MAX_UPLOAD_BYTES) {
      setFile(null)
      return setProblem(`That file is ${formatBytes(selected.size)}. The limit is ${formatBytes(MAX_UPLOAD_BYTES)}.`)
    }
    setProblem(null)
    setFile(selected)
    // Fingerprint the file in the browser so it can be compared with the server's value later.
    const mine = ++latest.current
    setLocalHash('computing')
    sha256Hex(selected).then(
      (h) => latest.current === mine && setLocalHash(h),
      () => latest.current === mine && setLocalHash(null),
    )
  }

  async function upload() {
    if (!file) return
    setPhase('uploading')
    setProgress(0)
    setError(null)
    try {
      const res = await api.uploadDocument(caseId, file, (p) => {
        setProgress(p)
        if (p >= 1) setPhase('processing')
      })
      setResult(res)
      setPhase('done')
      onUploaded()
    } catch (e) {
      setError(e instanceof Error ? e : new Error('Upload failed.'))
      setPhase('error')
    }
  }

  const busy = phase === 'uploading' || phase === 'processing'
  const existingId = (error as ApiError | null)?.body
    ? ((error as ApiError).body as { detail?: { existing_document_id?: string } }).detail?.existing_document_id
    : undefined

  return (
    <section aria-labelledby="upload-heading" className="rounded border border-slate-200 bg-white p-6">
      <h2 id="upload-heading" className="text-lg font-semibold">
        Upload a document
      </h2>
      <p className="mt-1 text-sm text-slate-600">
        PDF, JPG, PNG or TIFF, up to {formatBytes(MAX_UPLOAD_BYTES)}. Every file is scanned for malware and fingerprinted
        (SHA-256) before it is stored.
      </p>

      <div className="mt-4">
        <label htmlFor="file" className="block text-sm font-medium">
          Choose a file
        </label>
        <input
          id="file"
          ref={input}
          type="file"
          accept={ACCEPTED_EXTENSIONS.join(',')}
          disabled={busy}
          onChange={(e) => choose(e.target.files?.[0])}
          className="mt-1 block w-full text-sm file:mr-3 file:rounded file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5"
        />
      </div>

      {problem && (
        <div className="mt-3">
          <Notice kind="warning">{problem}</Notice>
        </div>
      )}

      {file && (
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-slate-500">File</dt>
          <dd>
            {file.name} ({formatBytes(file.size)})
          </dd>
          <dt className="text-slate-500">Fingerprint in your browser</dt>
          <dd>
            {localHash === 'computing' && <span className="text-slate-500">Calculating…</span>}
            {typeof localHash === 'string' && localHash !== 'computing' && <HashValue value={localHash} />}
            {localHash === null && <span className="text-slate-500">Not available in this browser</span>}
          </dd>
        </dl>
      )}

      <div className="mt-4 flex items-center gap-3">
        <button className={buttonPrimary} disabled={!file || busy} onClick={() => void upload()}>
          {busy ? 'Uploading…' : 'Upload'}
        </button>
      </div>

      {busy && (
        <div className="mt-4" role="status" aria-live="polite">
          <progress className="h-2 w-full" value={Math.round(progress * 100)} max={100} aria-label="Upload progress" />
          <p className="mt-1 text-sm text-slate-600">
            {phase === 'uploading'
              ? `Sending… ${Math.round(progress * 100)}%`
              : 'Sent. The server is scanning for malware and storing the original…'}
          </p>
        </div>
      )}

      {phase === 'error' && error && (
        <div className="mt-4">
          <Notice kind="error" title="The upload was not accepted">
            <p>{error.message}</p>
            {existingId && (
              <p className="mt-1">
                <Link className="underline" to={`/cases/${caseId}/documents/${existingId}`}>
                  Open the existing copy
                </Link>
              </p>
            )}
          </Notice>
        </div>
      )}

      {phase === 'done' && result && (
        <div className="mt-4 space-y-3">
          <Notice kind="success" title="Stored safely">
            <p>
              The original was scanned, fingerprinted and stored. It cannot be changed or deleted.{' '}
              <Link className="underline" to={`/cases/${caseId}/documents/${result.id}`}>
                Open the document
              </Link>
            </p>
            <p className="mt-2">
              Server fingerprint: <HashValue value={result.sha256} />
            </p>
          </Notice>
          {typeof localHash === 'string' && localHash !== 'computing' && localHash === result.sha256 && (
            <Notice kind="success">The server&apos;s fingerprint matches the one your browser calculated.</Notice>
          )}
          {typeof localHash === 'string' && localHash !== 'computing' && localHash !== result.sha256 && (
            <Notice kind="error" title="Fingerprints do not match">
              The stored file differs from the one on your computer. Do not rely on this upload; tell an administrator.
            </Notice>
          )}
          {!result.queued && (
            <Notice kind="warning">
              The file is stored, but the processing queue could not be reached, so processing has not been scheduled yet.
            </Notice>
          )}
        </div>
      )}
    </section>
  )
}
