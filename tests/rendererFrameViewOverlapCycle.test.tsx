// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Canvas, Frame, SourceRef } from '../shared/types'

vi.mock('../src/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/api')>()),
  api: { addComment: vi.fn(), updateFrame: vi.fn(() => Promise.resolve({})) },
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { RENDERER_SCHEMA_VERSION, rendererFrameStateFromRender, rendererSelectorForNode } =
  await import('../src/lib/api')
const { useStore } = await import('../src/lib/store')
const { FrameView } = await import('../src/components/FrameView')
const { TooltipProvider } = await import('../src/components/ui/tooltip')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const ref = (nodeId: string, line: number, b: [number, number, number, number], parentNodeId?: string): SourceRef => ({
  file: 'app/src/main/java/com/example/ui/Screen.kt',
  line,
  composable: nodeId.split(':')[2]!.split('#')[0]!,
  nodeId,
  ...(parentNodeId ? { parentNodeId } : {}),
  boundsPx: { left: b[0], top: b[1], right: b[2], bottom: b[3] },
  imageWidthPx: 600,
  imageHeightPx: 800,
})

/* Column > Card > Badge all cover the point (200, 200) in PNG px; the worker lists them back to front */
const BADGE = ref('Screen.kt:30:Badge#0', 30, [150, 150, 250, 250], 'Screen.kt:18:Card#0')
const CARD = ref('Screen.kt:18:Card#0', 18, [60, 120, 540, 360], 'Screen.kt:10:Column#0')
const COLUMN = ref('Screen.kt:10:Column#0', 10, [0, 0, 600, 800])

const frame: Frame = {
  id: 'f-overlap',
  canvasId: 'c-overlap',
  name: 'Overlap',
  x: 0,
  y: 0,
  width: 300,
  height: 400,
  html: '',
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Tester',
}

function rect(): DOMRect {
  return { left: 0, top: 0, right: 300, bottom: 400, width: 300, height: 400, x: 0, y: 0, toJSON: () => ({}) }
}

describe('FrameView overlapping layer cycling', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    const canvas: Canvas = {
      id: 'c-overlap',
      name: 'Overlap',
      createdAt: 1,
      updatedAt: 1,
      frames: [frame],
      tokens: [],
      tokenThemes: [],
    }
    useStore.getState().setCanvas(canvas)
    useStore.getState().setComments([])
    useStore.getState().setTool('select')
    useStore.getState().pickElement(null)
    const render = {
      schemaVersion: RENDERER_SCHEMA_VERSION,
      commitSha: '1'.repeat(40),
      dirtyTree: false,
      previewId: 'com.example.ui.ScreenKt.Preview',
      themeMode: 'light' as const,
      imageWidthPx: 600,
      imageHeightPx: 800,
      renderPngBase64: PNG,
      sourceRefs: [COLUMN, CARD, BADGE],
      telemetry: {
        schemaVersion: RENDERER_SCHEMA_VERSION,
        syncMs: 1,
        psiScanMs: 1,
        compileMs: 1,
        layoutlibRenderMs: 1,
        totalReloadMs: 1,
        overrideFastPathMs: null,
        lintMs: 1,
        heapUsedMb: 1,
        moduleCount: 1,
        uiLocCount: 1,
        cacheHit: true,
        coalescedCount: 0,
        conflictCount: 0,
      },
    }
    useStore
      .getState()
      .setExternalRendererFrame(
        'f-overlap',
        rendererFrameStateFromRender(render, { workerBaseUrl: 'http://127.0.0.1:1' }),
      )
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  function clickAt(surface: HTMLElement, x: number, y: number) {
    act(() => {
      surface.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x, clientY: y }))
    })
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: x, clientY: y }))
    })
  }
  const picked = () => useStore.getState().selectedElement?.selector

  it('steps back through overlapping layers on repeat clicks at one point and restarts at a new point', () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <FrameView frame={frame} layoutZoom={1} />
        </TooltipProvider>,
      ),
    )
    const surface = container.querySelector<HTMLElement>('[data-frame-surface]')!
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(rect())

    /* display (100,100) -> PNG (200,200): all three layers cover it */
    clickAt(surface, 100, 100)
    expect(picked()).toBe(rendererSelectorForNode(BADGE.nodeId))
    clickAt(surface, 100, 100)
    expect(picked()).toBe(rendererSelectorForNode(CARD.nodeId))
    clickAt(surface, 100, 100)
    expect(picked()).toBe(rendererSelectorForNode(COLUMN.nodeId))
    clickAt(surface, 100, 100)
    expect(picked()).toBe(rendererSelectorForNode(BADGE.nodeId))

    /* a new point restarts at the front-most layer there: (200,300) -> PNG (400,600) only the Column */
    clickAt(surface, 200, 300)
    expect(picked()).toBe(rendererSelectorForNode(COLUMN.nodeId))
  })
})
