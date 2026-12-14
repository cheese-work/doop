// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Canvas } from '../shared/types'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { useStore } = await import('../src/lib/store')
const { RENDERER_SCHEMA_VERSION } = await import('../src/lib/api')
const { RendererDiagnosticsDrawer } = await import('../src/components/RendererDiagnosticsDrawer')
const { diagnosticsEntryFromError, diagnosticsEntryFromRender } = await import('../src/lib/rendererDiagnostics')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const telemetry = {
  schemaVersion: RENDERER_SCHEMA_VERSION,
  traceId: 'trace-abc',
  syncMs: 10,
  psiScanMs: 8,
  compileMs: 80,
  layoutlibRenderMs: 20,
  totalReloadMs: 118,
  overrideFastPathMs: null,
  lintMs: 4,
  heapUsedMb: 120,
  moduleCount: 1,
  uiLocCount: 100,
  cacheHit: true,
  coalescedCount: 0,
  conflictCount: 2,
}

const canvas: Canvas = {
  id: 'c-diag-1',
  name: 'Diag',
  createdAt: 1,
  updatedAt: 1,
  frames: [],
  tokens: [],
  tokenThemes: [],
}

describe('RendererDiagnosticsDrawer', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    useStore.getState().setCanvas(canvas)
    useStore.setState({ rendererDiagnostics: [] })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  const drawer = () => document.body.querySelector('[data-testid="renderer-diagnostics-drawer"]')

  it('shows an empty state and disables copy when nothing was recorded', () => {
    act(() => root.render(<RendererDiagnosticsDrawer open onClose={() => {}} />))
    expect(document.body.querySelector('[data-testid="renderer-diagnostics-empty"]')).not.toBeNull()
    expect(document.body.querySelector<HTMLButtonElement>('[data-testid="renderer-diagnostics-copy"]')?.disabled).toBe(
      true,
    )
  })

  it('lists file:line, severity, message, traceId and timings for a failed render', () => {
    act(() => {
      useStore.getState().recordRendererDiagnostics(
        diagnosticsEntryFromError(
          {
            schemaVersion: RENDERER_SCHEMA_VERSION,
            error: 'compile failed',
            errorCode: 'COMPILE_ERROR',
            traceId: 'trace-abc',
            diagnostics: [
              { file: 'app/Home.kt', line: 12, column: 5, severity: 'error', message: 'Unresolved reference: foo' },
            ],
            errorSummary: {
              category: 'compile',
              message: 'compile failed',
              rootCause: 'Unresolved reference',
              stackTraceExcerpt: null,
            },
            telemetry,
          } as never,
          { previewId: 'home', now: 1 },
        ),
      )
    })
    act(() => root.render(<RendererDiagnosticsDrawer open onClose={() => {}} />))
    const text = drawer()?.textContent ?? ''
    expect(text).toContain('app/Home.kt:12:5')
    expect(text).toContain('Unresolved reference: foo')
    expect(text).toContain('trace-abc')
    expect(text).toContain('118 ms')
    expect(text).toContain('Failed')
  })

  it('copies the diagnostic bundle to the clipboard', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    act(() => {
      useStore
        .getState()
        .recordRendererDiagnostics(
          diagnosticsEntryFromRender({ traceId: 'trace-ok', telemetry } as never, { previewId: 'home', now: 2 }),
        )
    })
    act(() => root.render(<RendererDiagnosticsDrawer open onClose={() => {}} />))
    const btn = document.body.querySelector<HTMLButtonElement>('[data-testid="renderer-diagnostics-copy"]')
    await act(async () => btn?.click())
    expect(writeText).toHaveBeenCalledTimes(1)
    const bundle = (writeText.mock.calls[0] as unknown as [string])[0]
    expect(bundle).toContain('trace-ok')
    expect(bundle).toContain('totalReloadMs=118')
  })

  it('records a failure without touching the canvas or an unsent draft', () => {
    const draft = document.createElement('textarea')
    document.body.appendChild(draft)
    act(() => root.render(<RendererDiagnosticsDrawer open={false} onClose={() => {}} />))
    draft.value = 'unsent comment'
    const before = useStore.getState().canvas
    act(() => {
      useStore.getState().recordRendererDiagnostics(
        diagnosticsEntryFromError(
          {
            schemaVersion: RENDERER_SCHEMA_VERSION,
            error: 'boom',
            errorCode: 'X',
            traceId: 't',
            diagnostics: [],
            errorSummary: null,
            telemetry,
          } as never,
          { previewId: 'home', now: 3 },
        ),
      )
    })
    expect(useStore.getState().canvas).toBe(before)
    expect(draft.value).toBe('unsent comment')
    expect(useStore.getState().rendererDiagnostics).toHaveLength(1)
    draft.remove()
  })
})
