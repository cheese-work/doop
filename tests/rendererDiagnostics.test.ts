import { describe, expect, it } from 'vitest'
import {
  HealthResponseSchema,
  RENDERER_SCHEMA_VERSION,
  RenderErrorResponseSchema,
  RenderResponseSchema,
  TelemetryRecordSchema,
} from '../src/lib/api'
import {
  DIAGNOSTICS_HISTORY_LIMIT,
  buildDiagnosticsBundle,
  diagnosticsEntryFromError,
  diagnosticsEntryFromRender,
  pushDiagnosticsEntry,
} from '../src/lib/rendererDiagnostics'

const telemetry = {
  schemaVersion: RENDERER_SCHEMA_VERSION,
  syncMs: 1,
  psiScanMs: 2,
  compileMs: 3,
  layoutlibRenderMs: 4,
  totalReloadMs: 10,
  overrideFastPathMs: null,
  lintMs: null,
  heapUsedMb: 256,
  moduleCount: 2,
  uiLocCount: 30,
  cacheHit: false,
  coalescedCount: 0,
  conflictCount: 1,
}

const errorBody = {
  schemaVersion: RENDERER_SCHEMA_VERSION,
  error: 'Compilation failed',
  errorCode: 'COMPILE_ERROR',
  traceId: 'trace-1',
  diagnostics: [{ file: 'app/Home.kt', line: 12, column: 5, severity: 'ERROR', message: "Expecting ')'" }],
  errorSummary: {
    category: 'COMPILE_ERROR',
    message: 'Compilation failed',
    rootCause: 'KotlinSyntax',
    stackTraceExcerpt: null,
  },
  telemetry: { ...telemetry, traceId: 'trace-1' },
}

describe('renderer diagnostics contract', () => {
  it('parses a failed render body with structured diagnostics', () => {
    const parsed = RenderErrorResponseSchema.parse(errorBody)
    expect(parsed.diagnostics[0]).toMatchObject({ file: 'app/Home.kt', line: 12, severity: 'ERROR' })
    expect(parsed.telemetry.traceId).toBe('trace-1')
  })

  it('keeps legacy telemetry and health bodies valid', () => {
    expect(TelemetryRecordSchema.safeParse(telemetry).success).toBe(true)
    expect(
      HealthResponseSchema.safeParse({
        schemaVersion: RENDERER_SCHEMA_VERSION,
        status: 'ok',
        irPluginEnabled: true,
        nonRootUid: 1000,
      }).success,
    ).toBe(true)
    const health = HealthResponseSchema.parse({
      schemaVersion: RENDERER_SCHEMA_VERSION,
      status: 'ok',
      irPluginEnabled: true,
      nonRootUid: 1000,
      lastTraceId: 't',
      lastDiagnostics: errorBody.diagnostics,
      lastErrorSummary: errorBody.errorSummary,
    })
    expect(health.lastTraceId).toBe('t')
  })

  it('accepts optional traceId, diagnostics and null errorSummary on a render success', () => {
    const body = {
      schemaVersion: RENDERER_SCHEMA_VERSION,
      commitSha: 'abc',
      dirtyTree: false,
      previewId: 'p',
      themeMode: 'light',
      imageWidthPx: 10,
      imageHeightPx: 10,
      renderPngBase64: 'AA==',
      sourceRefs: [],
      telemetry,
      traceId: 'trace-2',
      diagnostics: [],
      errorSummary: null,
    }
    expect(RenderResponseSchema.parse(body).traceId).toBe('trace-2')
    const { traceId: _t, diagnostics: _d, errorSummary: _e, ...legacy } = body
    expect(RenderResponseSchema.safeParse(legacy).success).toBe(true)
  })
})

describe('diagnostics history and bundle', () => {
  it('records a failed render with file:line, message and traceId', () => {
    const entry = diagnosticsEntryFromError(RenderErrorResponseSchema.parse(errorBody), { previewId: 'p', now: 5 })
    expect(entry).toMatchObject({ ok: false, traceId: 'trace-1', previewId: 'p', at: 5 })
    expect(entry.diagnostics[0]).toMatchObject({ file: 'app/Home.kt', line: 12 })
  })

  it('keeps only the most recent entries, newest first', () => {
    let list: ReturnType<typeof pushDiagnosticsEntry> = []
    for (let i = 0; i < DIAGNOSTICS_HISTORY_LIMIT + 3; i++) {
      list = pushDiagnosticsEntry(
        list,
        diagnosticsEntryFromRender(
          { traceId: `t${i}`, telemetry: TelemetryRecordSchema.parse(telemetry) },
          { previewId: 'p', now: i },
        ),
      )
    }
    expect(list).toHaveLength(DIAGNOSTICS_HISTORY_LIMIT)
    expect(list[0]?.traceId).toBe(`t${DIAGNOSTICS_HISTORY_LIMIT + 2}`)
  })

  it('builds a copyable bundle with timings, errors and traceId', () => {
    const failed = diagnosticsEntryFromError(RenderErrorResponseSchema.parse(errorBody), { previewId: 'p', now: 5 })
    const text = buildDiagnosticsBundle([failed])
    expect(text).toContain('trace-1')
    expect(text).toContain('app/Home.kt:12:5')
    expect(text).toContain("Expecting ')'")
    expect(text).toContain('totalReloadMs')
    expect(buildDiagnosticsBundle([])).toContain('no renders recorded')
  })
})
