import { useState, type ReactNode } from 'react'
import type { StageStatus } from '../api/types'
import { shortHash } from '../lib/format'

export const buttonPrimary =
  'inline-flex items-center rounded bg-indigo-700 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-700 disabled:cursor-not-allowed disabled:opacity-50'
export const buttonSecondary =
  'inline-flex items-center rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-700'

export function Loading({ what = 'Loading' }: { what?: string }) {
  return (
    <p role="status" className="py-8 text-slate-500">
      {what}…
    </p>
  )
}

const noticeStyles = {
  error: 'border-red-300 bg-red-50 text-red-900',
  warning: 'border-amber-300 bg-amber-50 text-amber-900',
  success: 'border-emerald-300 bg-emerald-50 text-emerald-900',
  info: 'border-slate-300 bg-slate-50 text-slate-800',
} as const

export function Notice({
  kind = 'info',
  title,
  children,
}: {
  kind?: keyof typeof noticeStyles
  title?: string
  children?: ReactNode
}) {
  return (
    <div role={kind === 'error' ? 'alert' : 'status'} className={`rounded border px-4 py-3 text-sm ${noticeStyles[kind]}`}>
      {title && <p className="font-medium">{title}</p>}
      {children && <div className={title ? 'mt-1' : ''}>{children}</div>}
    </div>
  )
}

export function ErrorNotice({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  return (
    <Notice kind="error" title="Something went wrong">
      <p>{error.message}</p>
      {onRetry && (
        <button className={`${buttonSecondary} mt-3`} onClick={onRetry}>
          Try again
        </button>
      )}
    </Notice>
  )
}

const stageStyles: Record<StageStatus, { label: string; dot: string; text: string }> = {
  queued: { label: 'Queued', dot: 'bg-slate-400', text: 'text-slate-700 bg-slate-100' },
  running: { label: 'Running', dot: 'bg-sky-500 animate-pulse', text: 'text-sky-900 bg-sky-100' },
  done: { label: 'Done', dot: 'bg-emerald-500', text: 'text-emerald-900 bg-emerald-100' },
  failed: { label: 'Failed', dot: 'bg-red-500', text: 'text-red-900 bg-red-100' },
}

/** Status is shown as a word as well as a colour, so it never relies on colour alone. */
export function StatusBadge({ status }: { status: StageStatus }) {
  const s = stageStyles[status]
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${s.text}`}>
      <span aria-hidden className={`h-2 w-2 rounded-full ${s.dot}`} />
      {s.label}
    </span>
  )
}

export function HashValue({ value, short = false, label = 'SHA-256' }: { value: string; short?: boolean; label?: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard blocked: the full value is still selectable on screen */
    }
  }
  return (
    <span className="inline-flex items-center gap-2">
      <code className="break-all rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs" title={value}>
        {short ? shortHash(value) : value}
      </code>
      <button className="text-xs text-indigo-700 underline" onClick={() => void copy()} aria-label={`Copy ${label}`}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </span>
  )
}

export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold text-slate-900">{title}</h1>
      {children}
    </div>
  )
}
