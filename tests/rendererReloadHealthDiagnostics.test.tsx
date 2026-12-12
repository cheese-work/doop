// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Canvas, Frame, SourceRef } from '../shared/types'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { useStore } = await import('../src/lib/store')
const { RENDERER_SCHEMA_VERSION } = await import('../src/lib/api')
const { ExternalRendererController } = await import('../src/lib/externalRendererController')
const { RendererDiagnosticsDrawer } = await import('../src/components/RendererDiagnosticsDrawer')
const { CommentComposer } = await import('../src/components/CommentPopovers')
const { TooltipProvider } = await import('../src/components/ui/tooltip')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const SHA = '1'.repeat(64)
const REF: SourceRef = {
  file: 'app/src/main/java/com/example/Home.kt',
  line: 42,
  composable: 'Column',
  nodeId: 'Home.kt:42:Column#0',
  boundsPx: { left: 0, top: 0, right: 600, bottom: 800 },
  imageWidthPx: 600,
  imageHeightPx: 800,
}
const telemetry = {
  schemaVersion: RENDERER_SCHEMA_VERSION,
  syncMs: 1,
  psiScanMs: 1,
  compileMs: 1,
  layoutlibRenderMs: 1,
  totalReloadMs: 4,
  overrideFastPathMs: null,
  lintMs: null,
  heapUsedMb: 1,
  moduleCount: 1,
  uiLocCount: 1,
  cacheHit: false,
  coalescedCount: 0,
  conflictCount: 0,
}
const render = {
  schemaVersion: RENDERER_SCHEMA_VERSION,
  commitSha: 'a'.repeat(40),
  dirtyTree: false,
  previewId: 'com.example.HomePreview',
  themeMode: 'light',
  imageWidthPx: 600,
  imageHeightPx: 800,
  renderPngBase64: PNG,
  sourceRefs: [REF],
  fileSha256ByPath: { [REF.file]: SHA },
  telemetry,
}

const canvas: Canvas = {
  id: 'c-health-1',
  name: 'H',
  createdAt: 1,
  updatedAt: 1,
  frames: [],
  tokens: [],
  tokenThemes: [],
}
const createFrame = vi.fn(async (canvasId: string, input: Partial<Frame> & { name: string }): Promise<Frame> => ({
  id: 'f-health-1',
  canvasId,
  name: input.name,
  x: 0,
  y: 0,
  width: 300,
  height: 400,
  html: '',
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'T',
}))

describe('reload health failure reaches the diagnostics drawer', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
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
    vi.useRealTimers()
  })

  it('records file:line, message and traceId once per reload, keeps the canvas frame and the unsent comment draft', async () => {
    let healthy = true
    const health = () => ({
      schemaVersion: RENDERER_SCHEMA_VERSION,
      status: 'ok',
      irPluginEnabled: true,
      nonRootUid: 1000,
      revision: healthy ? 1 : 2,
      updatedAtEpochMs: healthy ? 1000 : 2000,
      previewCount: 1,
      lastReloadOk: healthy,
      lastReloadError: healthy ? null : 'e: Home.kt:7:3 Expecting an element',
      lastTraceId: healthy ? null : 'trace-reload-1',
      lastDiagnostics: healthy
        ? []
        : [{ file: 'app/Home.kt', line: 7, column: 3, severity: 'error', message: 'Expecting an element' }],
      lastErrorSummary: healthy
        ? null
        : {
            category: 'compile',
            message: 'compile failed',
            rootCause: 'Expecting an element',
            stackTraceExcerpt: null,
          },
    })
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input)
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
      if (url.endsWith('/health')) return json(health())
      if (url.endsWith('/previews'))
        return json({
          schemaVersion: RENDERER_SCHEMA_VERSION,
          revision: 1,
          updatedAtEpochMs: 1000,
          previews: [
            {
              previewId: render.previewId,
              displayName: 'Home',
              file: REF.file,
              composable: 'HomePreview',
              supportedThemes: ['light', 'dark'],
              isFallback: false,
            },
          ],
        })
      if (url.endsWith('/tokens'))
        return json({
          schemaVersion: RENDERER_SCHEMA_VERSION,
          tokens: {},
          schemes: { light: {}, dark: {} },
          spacingDp: {},
          cornerRadiusDp: {},
        })
      return json(render)
    }
    vi.stubGlobal('fetch', fetchMock)
    const controller = new ExternalRendererController({
      fetchImpl: fetchMock,
      createFrame,
      getActiveCanvasId: () => useStore.getState().canvas?.id,
    })
    await act(async () => {
      await controller.connect(canvas.id, render.previewId)
    })
    expect(controller.snapshot().status).toBe('connected')
    const before = useStore.getState().rendererDiagnostics.length

    await act(async () => {
      root.render(
        <TooltipProvider>
          <CommentComposer sourceRef={REF} onSubmit={() => {}} onCancel={() => {}} />
          <RendererDiagnosticsDrawer open onClose={() => {}} />
        </TooltipProvider>,
      )
    })
    const ta = container.querySelector<HTMLTextAreaElement>('textarea')!
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setter.call(ta, 'Unsent draft')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })

    healthy = false
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        await controller.pollOnce()
      })
    }

    expect(controller.snapshot().status).toBe('stale')
    const entries = useStore.getState().rendererDiagnostics
    expect(entries.length).toBe(before + 1) // two polls of one failed reload record once
    expect(entries[0]).toMatchObject({ ok: false, traceId: 'trace-reload-1' })
    const text = document.body.querySelector('[data-testid="renderer-diagnostics-drawer"]')?.textContent ?? ''
    expect(text).toContain('app/Home.kt:7:3')
    expect(text).toContain('Expecting an element')
    expect(text).toContain('trace-reload-1')
    expect(useStore.getState().externalRendererFrames()['f-health-1']?.renderPngBase64).toBe(PNG)
    expect(container.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Unsent draft')
  })
})
