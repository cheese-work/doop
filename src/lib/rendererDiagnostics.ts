import type { ErrorSummary, HealthResponse, RenderDiagnostic, RenderErrorResponse, TelemetryRecord } from './api'

export const DIAGNOSTICS_HISTORY_LIMIT = 10

export interface DiagnosticsEntry {
  /** wall-clock ms the entry was recorded */
  at: number
  previewId: string
  ok: boolean
  traceId: string | null
  telemetry: TelemetryRecord | null
  diagnostics: RenderDiagnostic[]
  errorSummary: ErrorSummary | null
  errorMessage: string | null
}

export function diagnosticsEntryFromRender(
  render: {
    traceId?: string | null
    telemetry: TelemetryRecord
    diagnostics?: RenderDiagnostic[]
    errorSummary?: ErrorSummary | null
  },
  meta: { previewId: string; now?: number },
): DiagnosticsEntry {
  return {
    at: meta.now ?? Date.now(),
    previewId: meta.previewId,
    ok: true,
    traceId: render.traceId ?? render.telemetry.traceId ?? null,
    telemetry: render.telemetry,
    diagnostics: render.diagnostics ?? [],
    errorSummary: render.errorSummary ?? null,
    errorMessage: null,
  }
}

export function diagnosticsEntryFromError(
  body: RenderErrorResponse,
  meta: { previewId: string; now?: number },
): DiagnosticsEntry {
  return {
    at: meta.now ?? Date.now(),
    previewId: meta.previewId,
    ok: false,
    traceId: body.traceId,
    telemetry: body.telemetry,
    diagnostics: body.diagnostics,
    errorSummary: body.errorSummary,
    errorMessage: body.error,
  }
}

/** A failed background reload reported by the worker's health endpoint (it carries no timings). */
export function diagnosticsEntryFromHealth(
  health: Pick<HealthResponse, 'lastReloadError' | 'lastTraceId' | 'lastDiagnostics' | 'lastErrorSummary'>,
  meta: { previewId: string; now?: number },
): DiagnosticsEntry {
  return {
    at: meta.now ?? Date.now(),
    previewId: meta.previewId,
    ok: false,
    traceId: health.lastTraceId ?? null,
    telemetry: null,
    diagnostics: health.lastDiagnostics ?? [],
    errorSummary: health.lastErrorSummary ?? null,
    errorMessage: health.lastReloadError || 'Worker reload failed',
  }
}

/** Newest first, capped at {@link DIAGNOSTICS_HISTORY_LIMIT}. */
export function pushDiagnosticsEntry(list: readonly DiagnosticsEntry[], entry: DiagnosticsEntry): DiagnosticsEntry[] {
  return [entry, ...list].slice(0, DIAGNOSTICS_HISTORY_LIMIT)
}

export function formatDiagnosticLocation(d: RenderDiagnostic): string {
  return `${d.file}:${d.line}${d.column ? `:${d.column}` : ''}`
}

const TIMING_KEYS = [
  'syncMs',
  'psiScanMs',
  'compileMs',
  'layoutlibRenderMs',
  'totalReloadMs',
  'heapUsedMb',
  'cacheHit',
  'conflictCount',
] as const

/** Plain-text bundle an agent can paste to debug a failed or slow render. */
export function buildDiagnosticsBundle(entries: readonly DiagnosticsEntry[]): string {
  if (entries.length === 0) return 'Renderer diagnostics: no renders recorded'
  const lines = ['Renderer diagnostics']
  for (const e of entries) {
    lines.push(
      '',
      `[${new Date(e.at).toISOString()}] ${e.ok ? 'OK' : 'FAILED'} preview=${e.previewId} traceId=${e.traceId ?? 'n/a'}`,
    )
    if (e.errorMessage) lines.push(`error: ${e.errorMessage}`)
    if (e.errorSummary) {
      lines.push(`category: ${e.errorSummary.category}`, `rootCause: ${e.errorSummary.rootCause}`)
      if (e.errorSummary.stackTraceExcerpt) lines.push('stack:', e.errorSummary.stackTraceExcerpt)
    }
    for (const d of e.diagnostics) lines.push(`${d.severity} ${formatDiagnosticLocation(d)} ${d.message}`)
    if (e.telemetry) lines.push(TIMING_KEYS.map((k) => `${k}=${e.telemetry?.[k] ?? 'n/a'}`).join(' '))
  }
  return lines.join('\n')
}
