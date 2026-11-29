import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import type { CaseDetail as CaseDetailT, DocumentDetail, DocumentSummary } from '../api/types'
import { Layout } from '../components/Layout'
import { fakeApi, fakeAuth, renderAt } from '../test/helpers'
import { AuditPage } from './AuditPage'
import { CaseDetail } from './CaseDetail'
import { CaseList } from './CaseList'
import { DocumentPage } from './DocumentPage'
import { NewCase } from './NewCase'

const SHA_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
const aCase = (over = {}): CaseDetailT => ({
  id: 'c1', title: 'Online fraud ring', status: 'open', created_at: '2026-03-04T10:00:00Z', my_role: 'investigator', document_count: 0, created_by: 'u', ...over,
})
const aDoc = (over: Partial<DocumentSummary> = {}): DocumentSummary => ({
  id: 'd1', original_filename: 'fir101.pdf', sha256: 'a'.repeat(64), size_bytes: 2048, content_type: 'application/pdf', uploaded_at: '2026-03-04T10:05:00Z', uploaded_by: 'alice', ...over,
})

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)))
  return { promise, resolve, reject }
}

describe('CaseList', () => {
  it('shows a loading state, then the cases', async () => {
    const d = deferred<ReturnType<typeof aCase>[]>()
    renderAt(<CaseList />, { api: fakeApi({ listCases: vi.fn(() => d.promise) }) })
    expect(screen.getByRole('status')).toHaveTextContent(/loading/i)
    d.resolve([aCase({ document_count: 3 })])
    const row = (await screen.findByRole('link', { name: 'Online fraud ring' })).closest('tr')!
    expect(row).toHaveTextContent('investigator')
    expect(within(row).getByText('3')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /new case/i })).toHaveAttribute('href', '/cases/new')
  })

  it('explains an empty list', async () => {
    renderAt(<CaseList />, { api: fakeApi({ listCases: vi.fn(async () => []) }) })
    expect(await screen.findByText(/you have no cases yet/i)).toBeInTheDocument()
  })

  it('shows the error and retries', async () => {
    const listCases = vi.fn().mockRejectedValueOnce(new ApiError(503, 'A required service is unavailable.')).mockResolvedValue([aCase()])
    renderAt(<CaseList />, { api: fakeApi({ listCases }) })
    expect(await screen.findByRole('alert')).toHaveTextContent('A required service is unavailable.')
    await userEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(await screen.findByRole('link', { name: 'Online fraud ring' })).toBeInTheDocument()
    expect(listCases).toHaveBeenCalledTimes(2)
  })
})

describe('NewCase', () => {
  it('will not submit a blank title', async () => {
    const createCase = vi.fn()
    renderAt(<NewCase />, { api: fakeApi({ createCase }) })
    await userEvent.type(screen.getByLabelText(/case title/i), '   ')
    await userEvent.click(screen.getByRole('button', { name: /create case/i }))
    expect(screen.getByRole('alert')).toHaveTextContent(/enter a title/i)
    expect(createCase).not.toHaveBeenCalled()
  })

  it('creates the case with a trimmed title and opens it', async () => {
    const createCase = vi.fn(async () => aCase({ id: 'new-id' }))
    renderAt(<NewCase />, { api: fakeApi({ createCase }), path: '/cases/new', route: '/cases/new' })
    await userEvent.type(screen.getByLabelText(/case title/i), '  Fake courier scam  ')
    await userEvent.click(screen.getByRole('button', { name: /create case/i }))
    expect(createCase).toHaveBeenCalledWith('Fake courier scam')
    expect(await screen.findByText('navigated elsewhere')).toBeInTheDocument()
  })

  it('shows a server error and lets the user try again', async () => {
    const createCase = vi.fn(async () => Promise.reject(new ApiError(403, 'You do not have permission to do that.')))
    renderAt(<NewCase />, { api: fakeApi({ createCase }) })
    await userEvent.type(screen.getByLabelText(/case title/i), 'x')
    await userEvent.click(screen.getByRole('button', { name: /create case/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission')
    expect(screen.getByRole('button', { name: /create case/i })).toBeEnabled()
  })
})

function caseApi(over = {}) {
  return fakeApi({
    getCase: vi.fn(async () => aCase()),
    listDocuments: vi.fn(async () => [] as DocumentSummary[]),
    ...over,
  })
}
const renderCase = (api = caseApi()) => renderAt(<CaseDetail />, { api, path: '/cases/c1', route: '/cases/:caseId' })
const pick = async (file: File) =>
  userEvent.setup({ applyAccept: false }).upload(screen.getByLabelText(/choose a file/i), file)

describe('CaseDetail and upload', () => {
  it('lists documents with short, copyable hashes', async () => {
    renderCase(caseApi({ listDocuments: vi.fn(async () => [aDoc()]), getCase: vi.fn(async () => aCase({ document_count: 1 })) }))
    const link = await screen.findByRole('link', { name: 'fir101.pdf' })
    expect(link).toHaveAttribute('href', '/cases/c1/documents/d1')
    expect(screen.getByText('aaaaaaaaaa…aaaaaa')).toBeInTheDocument()
    expect(screen.getByText('Documents (1)')).toBeInTheDocument()
  })

  it('says so when there are no documents', async () => {
    renderCase()
    expect(await screen.findByText(/no documents yet/i)).toBeInTheDocument()
  })

  it('refuses unsupported and oversized files before uploading anything', async () => {
    const uploadDocument = vi.fn()
    renderCase(caseApi({ uploadDocument }))
    await screen.findByText(/no documents yet/i)
    await pick(new File(['x'], 'malware.exe'))
    expect(screen.getByText(/unsupported file type/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^upload$/i })).toBeDisabled()
    const big = new File(['x'], 'big.pdf')
    Object.defineProperty(big, 'size', { value: 26 * 1024 * 1024 })
    await pick(big)
    expect(screen.getByText(/the limit is 25.0 MB/i)).toBeInTheDocument()
    expect(uploadDocument).not.toHaveBeenCalled()
  })

  it('shows progress, then the server hash and a match with the hash computed in the browser', async () => {
    const d = deferred<{ id: string; sha256: string; size_bytes: number; queued: boolean }>()
    let report: (p: number) => void = () => {}
    const uploadDocument = vi.fn((_c: string, _f: File, onProgress: (p: number) => void) => ((report = onProgress), d.promise))
    renderCase(caseApi({ uploadDocument }))
    await screen.findByText(/no documents yet/i)

    await pick(new File(['abc'], 'fir.pdf', { type: 'application/pdf' }))
    expect(await screen.findByText(SHA_ABC)).toBeInTheDocument() // fingerprint computed locally
    await userEvent.click(screen.getByRole('button', { name: /^upload$/i }))

    report(0.4)
    expect(await screen.findByText(/sending… 40%/i)).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: /upload progress/i })).toHaveValue(40)
    report(1)
    expect(await screen.findByText(/scanning for malware and storing/i)).toBeInTheDocument()

    d.resolve({ id: 'd7', sha256: SHA_ABC, size_bytes: 3, queued: true })
    expect(await screen.findByText('Stored safely')).toBeInTheDocument()
    expect(screen.getByText(/matches the one your browser calculated/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /open the document/i })).toHaveAttribute('href', '/cases/c1/documents/d7')
    expect(screen.queryByText(/processing queue could not be reached/i)).toBeNull()
  })

  it('warns loudly if the stored fingerprint differs from the local one', async () => {
    const uploadDocument = vi.fn(async () => ({ id: 'd7', sha256: 'f'.repeat(64), size_bytes: 3, queued: true }))
    renderCase(caseApi({ uploadDocument }))
    await screen.findByText(/no documents yet/i)
    await pick(new File(['abc'], 'fir.pdf'))
    await screen.findByText(SHA_ABC)
    await userEvent.click(screen.getByRole('button', { name: /^upload$/i }))
    expect(await screen.findByText('Fingerprints do not match')).toBeInTheDocument()
  })

  it('tells the user when processing could not be scheduled', async () => {
    const uploadDocument = vi.fn(async () => ({ id: 'd7', sha256: SHA_ABC, size_bytes: 3, queued: false }))
    renderCase(caseApi({ uploadDocument }))
    await screen.findByText(/no documents yet/i)
    await pick(new File(['abc'], 'fir.pdf'))
    await userEvent.click(screen.getByRole('button', { name: /^upload$/i }))
    expect(await screen.findByText(/processing queue could not be reached/i)).toBeInTheDocument()
  })

  it('refreshes the document list after a successful upload', async () => {
    const listDocuments = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([aDoc()])
    const uploadDocument = vi.fn(async () => ({ id: 'd1', sha256: SHA_ABC, size_bytes: 3, queued: true }))
    renderCase(caseApi({ listDocuments, uploadDocument }))
    await screen.findByText(/no documents yet/i)
    await pick(new File(['abc'], 'fir.pdf'))
    await userEvent.click(screen.getByRole('button', { name: /^upload$/i }))
    expect(await screen.findByRole('link', { name: 'fir101.pdf' })).toBeInTheDocument()
  })

  it('keeps the success message on screen while the case and document list refresh behind it', async () => {
    const listDocuments = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([aDoc()])
    const getCase = vi.fn(async () => aCase())
    const uploadDocument = vi.fn(async () => ({ id: 'd1', sha256: SHA_ABC, size_bytes: 3, queued: true }))
    renderCase(caseApi({ listDocuments, getCase, uploadDocument }))
    await screen.findByText(/no documents yet/i)
    await pick(new File(['abc'], 'fir.pdf'))
    await userEvent.click(screen.getByRole('button', { name: /^upload$/i }))
    await screen.findByText('Stored safely')
    await waitFor(() => expect(getCase).toHaveBeenCalledTimes(2))
    expect(await screen.findByRole('link', { name: 'fir101.pdf' })).toBeInTheDocument() // list refreshed...
    expect(screen.getByText('Stored safely')).toBeInTheDocument() // ...and the message survived
    expect(screen.queryByText(/loading the case/i)).toBeNull()
  })

  it('does not show one case\'s data while another case is loading', async () => {
    const getCase = vi.fn(async (id: string) => aCase({ id, title: `Case ${id}` }))
    const listDocuments = vi.fn(async (id: string) => (id === 'a' ? [aDoc({ original_filename: 'only-in-a.pdf' })] : []))
    const api = caseApi({ getCase, listDocuments })
    const { unmount } = renderAt(<CaseDetail />, { api, path: '/cases/a', route: '/cases/:caseId' })
    expect(await screen.findByRole('link', { name: 'only-in-a.pdf' })).toBeInTheDocument()
    unmount()
    renderAt(<CaseDetail />, { api, path: '/cases/b', route: '/cases/:caseId' })
    expect(await screen.findByRole('heading', { name: 'Case b' })).toBeInTheDocument()
    expect(screen.queryByText('only-in-a.pdf')).toBeNull()
  })

  it('explains a duplicate and links to the existing copy', async () => {
    const err = new ApiError(409, 'This exact file was already uploaded to this case.', {
      detail: { message: 'This exact file was already uploaded to this case.', existing_document_id: 'd9' },
    })
    renderCase(caseApi({ uploadDocument: vi.fn(async () => Promise.reject(err)) }))
    await screen.findByText(/no documents yet/i)
    await pick(new File(['abc'], 'fir.pdf'))
    await userEvent.click(screen.getByRole('button', { name: /^upload$/i }))
    expect(await screen.findByText(/already uploaded to this case/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /open the existing copy/i })).toHaveAttribute('href', '/cases/c1/documents/d9')
    expect(screen.getByRole('button', { name: /^upload$/i })).toBeEnabled()
  })

  it('shows malware rejection and other server errors', async () => {
    renderCase(caseApi({ uploadDocument: vi.fn(async () => Promise.reject(new ApiError(422, 'File failed malware scan'))) }))
    await screen.findByText(/no documents yet/i)
    await pick(new File(['abc'], 'fir.pdf'))
    await userEvent.click(screen.getByRole('button', { name: /^upload$/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('File failed malware scan')
  })

  it('shows 404 when the case is not accessible', async () => {
    renderCase(caseApi({ getCase: vi.fn(async () => Promise.reject(new ApiError(404, 'Case not found'))) }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Case not found')
  })
})

const stages = (over: Record<string, Partial<DocumentDetail['stages'][number]>> = {}): DocumentDetail['stages'] =>
  [
    ['upload', 'Upload received', 'done'], ['malware_scan', 'Malware scan', 'done'], ['hash_and_store', 'SHA-256 and secure storage', 'done'],
    ['pages', 'Split into pages', 'queued'], ['ocr', 'Text recognition (OCR)', 'queued'], ['normalize', 'Language and text clean-up', 'queued'],
    ['segment', 'Section detection', 'queued'], ['identifiers', 'Identifier extraction and validation', 'queued'],
  ].map(([stage, label, status]) => ({ stage, label, status, detail: null, updated_at: null, ...over[stage] }) as DocumentDetail['stages'][number])

const aDocDetail = (s = stages()): DocumentDetail => ({
  ...aDoc(), case_id: 'c1', storage_uri: 's3://originals/c1/abc/fir101.pdf', stages: s, pages: [],
  provenance: [{ action: 'UPLOAD', actor: 'alice', tool: 'api', tool_version: '0.1.0', input_hash: 'x', output_hash: 'x', ts: '2026-03-04T10:05:00Z' }],
})
const renderDoc = (detail: DocumentDetail) =>
  renderAt(<DocumentPage />, { api: fakeApi({ getDocument: vi.fn(async () => detail) }), path: '/cases/c1/documents/d1', route: '/cases/:caseId/documents/:documentId' })

describe('DocumentPage', () => {
  it('shows the fingerprint, storage location, every stage and the history', async () => {
    renderDoc(aDocDetail())
    expect(await screen.findByRole('heading', { name: 'fir101.pdf' })).toBeInTheDocument()
    expect(screen.getByText('a'.repeat(64))).toBeInTheDocument()
    expect(screen.getByText('s3://originals/c1/abc/fir101.pdf')).toBeInTheDocument()
    const items = within(screen.getByRole('list')).getAllByRole('listitem')
    expect(items).toHaveLength(8)
    expect(within(items[0]).getByText('Done')).toBeInTheDocument()
    expect(within(items[4]).getByText('Queued')).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'UPLOAD' })).toBeInTheDocument()
  })

  it('explains why later steps are still queued', async () => {
    renderDoc(aDocDetail())
    expect(await screen.findByText(/stay queued until the processing workers are running/i)).toBeInTheDocument()
  })

  it('shows running and failed steps, with the failure detail, and drops the waiting note', async () => {
    renderDoc(aDocDetail(stages({ pages: { status: 'done' }, ocr: { status: 'failed', detail: 'engine crashed' }, normalize: { status: 'running' } })))
    expect(await screen.findByText('engine crashed')).toBeInTheDocument()
    expect(screen.getByText('Failed')).toBeInTheDocument()
    expect(screen.getByText('Running')).toBeInTheDocument()
    expect(screen.queryByText(/stay queued/i)).toBeNull()
  })

  it('shows what each page is and which will be read with OCR', async () => {
    const detail = aDocDetail(stages({ pages: { status: 'done', detail: '3 pages: 1 with embedded text, 2 to be read with OCR' } }))
    detail.pages = [
      { page_no: 1, source: 'text_layer', width_px: 2481, height_px: 3508, dpi: 300, text_chars: 1400, text_flags: {}, ocr_confidence: null },
      { page_no: 2, source: 'text_layer_suspect', width_px: 2481, height_px: 3508, dpi: 300, text_chars: 300, text_flags: { unmapped_glyphs: 30, control_chars: 2 }, ocr_confidence: null },
      { page_no: 3, source: 'scanned', width_px: 2482, height_px: 3508, dpi: 300, text_chars: 0, text_flags: {}, ocr_confidence: null },
    ]
    renderDoc(detail)
    expect(await screen.findByRole('heading', { name: 'Pages (3)' })).toBeInTheDocument()
    const rows = within(screen.getByRole('table', { name: /pages of this document/i })).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(3)
    expect(within(rows[0]).getByText('Embedded text')).toBeInTheDocument()
    expect(within(rows[1]).getByText(/damaged; will be read with OCR/i)).toBeInTheDocument()
    expect(within(rows[1]).getByText('(32 unreadable characters found)')).toBeInTheDocument()
    expect(within(rows[2]).getByText(/scanned image; will be read with OCR/i)).toBeInTheDocument()
    expect(within(rows[0]).getByText(/2481 × 3508 at 300 dpi/)).toBeInTheDocument()
  })

  it('does not show a Pages section before the pages have been examined', async () => {
    renderDoc(aDocDetail())
    await screen.findByRole('heading', { name: 'fir101.pdf' })
    expect(screen.queryByRole('heading', { name: /^Pages/ })).toBeNull()
  })

  it('shows a finished step\'s detail in a neutral colour and a failed step\'s in red', async () => {
    renderDoc(aDocDetail(stages({ pages: { status: 'done', detail: '1 page: 1 with embedded text' }, ocr: { status: 'failed', detail: 'engine crashed' } })))
    const detail = await screen.findByText('1 page: 1 with embedded text')
    expect(detail).not.toHaveClass('text-red-800')
    expect(detail.parentElement).toHaveTextContent('Split into pages 1 page: 1 with embedded text')
    expect(screen.getByText('engine crashed')).toHaveClass('text-red-800')
  })

  it('reports a document that cannot be opened', async () => {
    renderAt(<DocumentPage />, {
      api: fakeApi({ getDocument: vi.fn(async () => Promise.reject(new ApiError(404, 'Document not found'))) }),
      path: '/cases/c1/documents/zz', route: '/cases/:caseId/documents/:documentId',
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Document not found')
  })

  it('refreshes the status on request', async () => {
    const getDocument = vi.fn(async () => aDocDetail())
    renderAt(<DocumentPage />, { api: fakeApi({ getDocument }), path: '/cases/c1/documents/d1', route: '/cases/:caseId/documents/:documentId' })
    await screen.findByRole('heading', { name: 'fir101.pdf' })
    await userEvent.click(screen.getByRole('button', { name: /refresh status/i }))
    await waitFor(() => expect(getDocument).toHaveBeenCalledTimes(2))
  })
})

describe('AuditPage', () => {
  it('reports an intact chain and reminds the user about the saved head hash', async () => {
    renderAt(<AuditPage />, { api: fakeApi({ verifyAudit: vi.fn(async () => ({ ok: true, entries: 42, head_hash: 'b'.repeat(64) })) }) })
    await userEvent.click(screen.getByRole('button', { name: /verify the audit log/i }))
    expect(await screen.findByText('The audit chain is intact')).toBeInTheDocument()
    expect(screen.getByText('42 entries checked.')).toBeInTheDocument()
    expect(screen.getByText('b'.repeat(64))).toBeInTheDocument()
    expect(screen.getByText(/cannot show that the newest entries were removed/i)).toBeInTheDocument()
  })

  it('reports a broken chain with the first bad entry', async () => {
    renderAt(<AuditPage />, { api: fakeApi({ verifyAudit: vi.fn(async () => ({ ok: false, first_bad_id: 17, problem: 'Entry 17 was modified.' })) }) })
    await userEvent.click(screen.getByRole('button', { name: /verify the audit log/i }))
    expect(await screen.findByText('The audit chain is NOT intact')).toBeInTheDocument()
    expect(screen.getByText('Entry 17 was modified.')).toBeInTheDocument()
    expect(screen.getByText(/first affected entry: 17/i)).toBeInTheDocument()
    expect(screen.queryByText('The audit chain is intact')).toBeNull()
  })

  it('treats anything other than ok:true as a failure', async () => {
    renderAt(<AuditPage />, { api: fakeApi({ verifyAudit: vi.fn(async () => ({}) as never) }) })
    await userEvent.click(screen.getByRole('button', { name: /verify the audit log/i }))
    expect(await screen.findByText('The audit chain is NOT intact')).toBeInTheDocument()
  })

  it('explains a permission refusal', async () => {
    renderAt(<AuditPage />, { api: fakeApi({ verifyAudit: vi.fn(async () => Promise.reject(new ApiError(403, 'Insufficient role'))) }) })
    await userEvent.click(screen.getByRole('button', { name: /verify the audit log/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/not allowed to run the audit check/i)
  })
})

describe('Layout', () => {
  const renderLayout = (roles: string[]) =>
    renderAt(<Layout />, { auth: fakeAuth(roles, 'priya') })

  it('shows who is signed in, the synthetic-data banner and no Audit link for investigators', () => {
    renderLayout(['investigator', 'default-roles-copilot', 'offline_access'])
    expect(screen.getByText('priya')).toBeInTheDocument()
    expect(screen.getByText('(investigator)')).toBeInTheDocument() // housekeeping roles are hidden
    expect(screen.getByText(/synthetic data only/i)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Audit' })).toBeNull()
  })

  it.each([['auditor'], ['admin']])('shows the Audit link to %s', (role) => {
    renderLayout([role])
    expect(screen.getByRole('link', { name: 'Audit' })).toHaveAttribute('href', '/audit')
  })

  it('signs out', async () => {
    const { auth } = renderLayout(['investigator'])
    await userEvent.click(screen.getByRole('button', { name: /sign out/i }))
    expect(auth.logout).toHaveBeenCalled()
  })
})
