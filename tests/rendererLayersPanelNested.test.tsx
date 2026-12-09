// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Canvas, SourceRef } from '../shared/types'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { useStore } = await import('../src/lib/store')
const { RENDERER_SCHEMA_VERSION, rendererFrameStateFromRender, rendererSelectorForNode } =
  await import('../src/lib/api')
const { LayersPanel, rendererLayerNodes } = await import('../src/components/LayersPanel')
const { TooltipProvider } = await import('../src/components/ui/tooltip')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const mk = (nodeId: string, line: number, parentNodeId?: string | null): SourceRef => ({
  file: 'app/Screen.kt',
  line,
  composable: nodeId.split(':').pop() ?? nodeId,
  nodeId,
  ...(parentNodeId !== undefined ? { parentNodeId } : {}),
  boundsPx: { left: 0, top: 0, right: 100, bottom: 100 },
  imageWidthPx: 600,
  imageHeightPx: 800,
})
const ROOT = mk('s:1:Root', 1)
const CARD = mk('s:2:Card', 2, ROOT.nodeId)
const LEAF = mk('s:3:Leaf', 3, CARD.nodeId)

function stateOf(refs: SourceRef[]) {
  return rendererFrameStateFromRender(
    {
      schemaVersion: RENDERER_SCHEMA_VERSION,
      commitSha: 'a'.repeat(40),
      dirtyTree: false,
      previewId: 'p',
      themeMode: 'light',
      imageWidthPx: 600,
      imageHeightPx: 800,
      renderPngBase64: PNG,
      sourceRefs: refs,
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
    },
    { workerBaseUrl: 'http://127.0.0.1:1', fileSha256ByPath: {} },
  )
}

describe('LayersPanel nested renderer tree', () => {
  let container: HTMLDivElement
  let root: Root
  const canvas: Canvas = {
    id: 'c-nest',
    name: 'Nest',
    createdAt: 1,
    updatedAt: 1,
    frames: [
      {
        id: 'f-1',
        canvasId: 'c-nest',
        name: 'Preview',
        x: 0,
        y: 0,
        width: 300,
        height: 400,
        html: '',
        createdAt: 1,
        updatedAt: 1,
        updatedBy: 'T',
      },
    ],
    tokens: [],
    tokenThemes: [],
  }

  beforeEach(() => {
    useStore.getState().setCanvas(canvas)
    useStore.getState().select(null)
    useStore.getState().pickElement(null)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const rowIds = () => [...container.querySelectorAll<HTMLElement>('[data-node-id]')].map((r) => r.dataset.nodeId)
  const mount = async () => {
    await act(async () => {
      root.render(
        <TooltipProvider>
          <LayersPanel onAddFrame={() => {}} />
        </TooltipProvider>,
      )
      await Promise.resolve()
    })
  }

  it('rendererLayerNodes nests by parentNodeId and stays flat without it', () => {
    const nested = rendererLayerNodes(stateOf([ROOT, CARD, LEAF]))
    expect(nested).toHaveLength(1)
    expect(nested[0]?.children[0]?.children[0]?.selector).toBe(rendererSelectorForNode(LEAF.nodeId))
    expect(rendererLayerNodes(stateOf([mk('a', 1), mk('b', 2)])).map((n) => n.children.length)).toEqual([0, 0])
  })

  it('collapses children until their ancestors open, and selecting a deep node auto-expands every ancestor', async () => {
    useStore.getState().setExternalRendererFrame('f-1', stateOf([ROOT, CARD, LEAF]))
    await mount()
    act(() => useStore.getState().select('f-1'))
    /* frame open, nested rows folded under Root */
    expect(rowIds()).toEqual([ROOT.nodeId])

    act(() => useStore.getState().pickElement({ frameId: 'f-1', selector: rendererSelectorForNode(LEAF.nodeId) }))
    expect(rowIds()).toEqual([ROOT.nodeId, CARD.nodeId, LEAF.nodeId])
  })
})
