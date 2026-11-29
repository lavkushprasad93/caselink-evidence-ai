export interface CaseSummary {
  id: string
  title: string
  status: string
  created_at: string
  my_role: string
  document_count: number
}
export interface CaseDetail extends CaseSummary {
  created_by: string
}
export interface DocumentSummary {
  id: string
  original_filename: string | null
  sha256: string
  size_bytes: number | null
  content_type: string | null
  uploaded_at: string
  uploaded_by: string
}
export type StageStatus = 'queued' | 'running' | 'done' | 'failed'
export interface Stage {
  stage: string
  label: string
  status: StageStatus
  detail: string | null
  updated_at: string | null
}
export interface ProvenanceEvent {
  action: string
  actor: string
  tool: string | null
  tool_version: string | null
  input_hash: string | null
  output_hash: string | null
  ts: string
}
export type PageSource = 'text_layer' | 'text_layer_suspect' | 'scanned' | 'image'
export interface PageInfo {
  page_no: number
  source: PageSource | null
  width_px: number | null
  height_px: number | null
  dpi: number | null
  text_chars: number | null
  text_flags: Record<string, number> | null
  ocr_confidence: number | null
}
export interface DocumentDetail extends DocumentSummary {
  case_id: string
  storage_uri: string
  stages: Stage[]
  pages: PageInfo[]
  provenance: ProvenanceEvent[]
}
export interface UploadResult {
  id: string
  sha256: string
  size_bytes: number
  queued: boolean
}
/** What the audit verification endpoint returns. Fields are optional because only `ok` is relied on. */
export interface AuditReport {
  ok: boolean
  entries?: number
  head_hash?: string | null
  first_bad_id?: number | null
  problem?: string | null
  [key: string]: unknown
}
