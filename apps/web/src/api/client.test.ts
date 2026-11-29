import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, createApi, detailMessage } from './client'

const ok = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response

describe('detailMessage', () => {
  it('understands every FastAPI error shape', () => {
    expect(detailMessage({ detail: 'plain' }, 'x')).toBe('plain')
    expect(detailMessage({ detail: { message: 'duplicate', existing_document_id: 'd1' } }, 'x')).toBe('duplicate')
    expect(detailMessage({ detail: [{ loc: ['body', 'title'], msg: 'too short' }] }, 'x')).toBe('title: too short')
    expect(detailMessage(null, 'fallback')).toBe('fallback')
    expect(detailMessage({}, 'fallback')).toBe('fallback')
  })
})

describe('createApi', () => {
  const fetchMock = vi.fn()
  beforeEach(() => vi.stubGlobal('fetch', fetchMock))
  afterEach(() => fetchMock.mockReset())

  it('sends the bearer token and returns the parsed body', async () => {
    fetchMock.mockResolvedValue(ok([{ id: '1' }]))
    const api = createApi(async () => 'tok', { baseUrl: 'http://api' })
    expect(await api.listCases()).toEqual([{ id: '1' }])
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('http://api/cases')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
  })

  it('posts JSON to create a case', async () => {
    fetchMock.mockResolvedValue(ok({ id: 'c' }, 201))
    await createApi(async () => 't', { baseUrl: 'http://api' }).createCase('My case')
    const [, init] = fetchMock.mock.calls[0]
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({ title: 'My case' })
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
  })

  it('turns error responses into ApiError with the server message', async () => {
    fetchMock.mockResolvedValue(ok({ detail: 'Case not found' }, 404))
    const err = await createApi(async () => 't').getCase('x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).status).toBe(404)
    expect((err as ApiError).message).toBe('Case not found')
  })

  it('uses a friendly message when the body has none, and survives non-JSON bodies', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503, json: async () => Promise.reject(new Error('html')) } as unknown as Response)
    await expect(createApi(async () => 't').listCases()).rejects.toThrow(/unavailable/i)
  })

  it('calls onUnauthorized on 401 only', async () => {
    const onUnauthorized = vi.fn()
    const api = createApi(async () => 't', { onUnauthorized })
    fetchMock.mockResolvedValueOnce(ok({ detail: 'Invalid or missing token' }, 401))
    await api.listCases().catch(() => {})
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
    fetchMock.mockResolvedValueOnce(ok({ detail: 'nope' }, 403))
    await api.listCases().catch(() => {})
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('reports an unreachable server clearly', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const err = (await createApi(async () => 't').listCases().catch((e: unknown) => e)) as ApiError
    expect(err.status).toBe(0)
    expect(err.message).toMatch(/could not reach the server/i)
  })
})

class FakeXHR {
  static last: FakeXHR
  upload: { onprogress: ((e: ProgressEventInit) => void) | null } = { onprogress: null }
  headers: Record<string, string> = {}
  method = ''
  url = ''
  body: unknown
  status = 0
  responseText = ''
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  open(method: string, url: string) {
    this.method = method
    this.url = url
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v
  }
  send(body: unknown) {
    this.body = body
    FakeXHR.last = this
  }
  respond(status: number, body: unknown) {
    this.status = status
    this.responseText = typeof body === 'string' ? body : JSON.stringify(body)
    this.onload?.()
  }
}

describe('uploadDocument', () => {
  beforeEach(() => vi.stubGlobal('XMLHttpRequest', FakeXHR))
  const file = new File(['%PDF-1.7 test'], 'fir.pdf', { type: 'application/pdf' })
  const start = async (opts = {}) => {
    const progress = vi.fn()
    const api = createApi(async () => 'tok', { baseUrl: 'http://api', ...opts })
    const promise = api.uploadDocument('case-1', file, progress)
    await Promise.resolve()
    await Promise.resolve()
    return { promise, progress }
  }

  it('posts the file as multipart with the token and reports progress', async () => {
    const { promise, progress } = await start()
    const xhr = FakeXHR.last
    expect(xhr.method).toBe('POST')
    expect(xhr.url).toBe('http://api/cases/case-1/documents')
    expect(xhr.headers.Authorization).toBe('Bearer tok')
    expect((xhr.body as FormData).get('file')).toBeInstanceOf(File)
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 25, total: 100 })
    xhr.upload.onprogress?.({ lengthComputable: false, loaded: 1, total: 0 })
    expect(progress).toHaveBeenCalledTimes(1)
    expect(progress).toHaveBeenCalledWith(0.25)
    xhr.respond(201, { id: 'd1', sha256: 'abc', size_bytes: 13, queued: true })
    expect(await promise).toEqual({ id: 'd1', sha256: 'abc', size_bytes: 13, queued: true })
  })

  it('rejects with the server message and keeps the body (duplicate upload)', async () => {
    const { promise } = await start()
    FakeXHR.last.respond(409, { detail: { message: 'Already uploaded', existing_document_id: 'd9' } })
    const err = (await promise.catch((e: unknown) => e)) as ApiError
    expect(err.status).toBe(409)
    expect(err.message).toBe('Already uploaded')
    expect((err.body as { detail: { existing_document_id: string } }).detail.existing_document_id).toBe('d9')
  })

  it('handles a non-JSON error page, a network failure and 401', async () => {
    const onUnauthorized = vi.fn()
    let { promise } = await start({ onUnauthorized })
    FakeXHR.last.respond(502, '<html>bad gateway</html>')
    await expect(promise).rejects.toThrow(/Upload failed \(502\)/)
    ;({ promise } = await start({ onUnauthorized }))
    FakeXHR.last.onerror?.()
    await expect(promise).rejects.toThrow(/Network error/)
    ;({ promise } = await start({ onUnauthorized }))
    FakeXHR.last.respond(401, { detail: 'Invalid or missing token' })
    await promise.catch(() => {})
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })
})
