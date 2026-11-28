import { config } from '../config'
import type {
  AuditReport,
  CaseDetail,
  CaseSummary,
  DocumentDetail,
  DocumentSummary,
  UploadResult,
} from './types'

export class ApiError extends Error {
  readonly status: number
  readonly body: unknown
  constructor(status: number, message: string, body?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

/** FastAPI sends `detail` as text, an object (for example a duplicate upload) or a validation list. */
export function detailMessage(body: unknown, fallback: string): string {
  const detail = (body as { detail?: unknown } | null)?.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    const first = detail[0] as { msg?: string; loc?: unknown[] } | undefined
    if (first?.msg) return first.loc?.length ? `${String(first.loc[first.loc.length - 1])}: ${first.msg}` : first.msg
  }
  if (detail && typeof detail === 'object' && typeof (detail as { message?: unknown }).message === 'string')
    return (detail as { message: string }).message
  return fallback
}

const FRIENDLY: Record<number, string> = {
  401: 'Your session has expired. Please sign in again.',
  403: 'You do not have permission to do that.',
  404: 'Not found, or you do not have access to it.',
  500: 'Something went wrong on the server.',
  503: 'A required service is unavailable. Please try again shortly.',
}

export type TokenProvider = () => Promise<string>

export function createApi(
  getToken: TokenProvider,
  options: { baseUrl?: string; onUnauthorized?: () => void } = {},
) {
  const base = options.baseUrl ?? config.apiUrl

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await getToken()
    let res: Response
    try {
      res = await fetch(`${base}${path}`, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${token}` },
      })
    } catch {
      throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
    }
    const body: unknown = await res.json().catch(() => null)
    if (!res.ok) {
      if (res.status === 401) options.onUnauthorized?.()
      throw new ApiError(res.status, detailMessage(body, FRIENDLY[res.status] ?? `Request failed (${res.status}).`), body)
    }
    return body as T
  }

  const json = (data: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })

  return {
    listCases: () => request<CaseSummary[]>('/cases'),
    createCase: (title: string) => request<CaseSummary>('/cases', json({ title })),
    getCase: (id: string) => request<CaseDetail>(`/cases/${id}`),
    listDocuments: (caseId: string) => request<DocumentSummary[]>(`/cases/${caseId}/documents`),
    getDocument: (caseId: string, documentId: string) =>
      request<DocumentDetail>(`/cases/${caseId}/documents/${documentId}`),
    verifyAudit: () => request<AuditReport>('/audit/verify'),

    /** XMLHttpRequest rather than fetch, because fetch cannot report upload progress. */
    async uploadDocument(
      caseId: string,
      file: File,
      onProgress: (fraction: number) => void,
    ): Promise<UploadResult> {
      const token = await getToken()
      return new Promise<UploadResult>((resolve, reject) => {
        const xhr = new XMLHttpRequest()
        xhr.open('POST', `${base}/cases/${caseId}/documents`)
        xhr.setRequestHeader('Authorization', `Bearer ${token}`)
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total)
        }
        xhr.onerror = () => reject(new ApiError(0, 'Network error during upload. Nothing was stored; try again.'))
        xhr.onabort = () => reject(new ApiError(0, 'Upload cancelled.'))
        xhr.onload = () => {
          let body: unknown = null
          try {
            body = JSON.parse(xhr.responseText)
          } catch {
            /* non-JSON error page */
          }
          if (xhr.status >= 200 && xhr.status < 300) return resolve(body as UploadResult)
          if (xhr.status === 401) options.onUnauthorized?.()
          reject(
            new ApiError(xhr.status, detailMessage(body, FRIENDLY[xhr.status] ?? `Upload failed (${xhr.status}).`), body),
          )
        }
        const form = new FormData()
        form.append('file', file)
        xhr.send(form)
      })
    },
  }
}

export type Api = ReturnType<typeof createApi>
