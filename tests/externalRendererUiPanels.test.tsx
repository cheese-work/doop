// @vitest-environment happy-dom
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Canvas, ElementComment, Frame, SourceRef } from '../shared/types'
import {
  EXTERNAL_RENDERER_SCHEMA_VERSION,
  PATCH_OUTCOMES,
  TokenPayloadSchema,
  type PatchOutcome,
  type RenderResponse,
  type TokenPayload,
} from '../src/lib/externalRendererContract'
import {
  externalRendererFrameStateFromRender,
  externalRendererSelectorForNode,
  externalRendererFrameSize,
  formatComposeTokenKey,
  formatSourceRef,
  normalizeComposeTokenEntry,
  sourceRefDisplayRect,
} from '../src/lib/externalRendererUi'
import { resolveSourceAtDisplayPoint } from '../src/lib/externalRendererBridge'

const addCommentMock = vi.fn(
  (
    frameId: string,
    input: {
      selector?: string
      elementId?: string
      snippet: string
      text: string
      x: number
      y: number
      sourceRef?: SourceRef
    },
  ): Promise<ElementComment> =>
    Promise.resolve({
      id: 'cmt-compose-1',
      canvasId: 'c-ext-renderer',
      frameId,
      snippet: input.snippet,
      text: input.text,
      x: input.x,
      y: input.y,
      from: 'Tester',
      at: 1_700_000_000_000,
      ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
    }),
)

vi.mock('../src/lib/api', () => ({
  api: {
    addComment: (...args: Parameters<typeof addCommentMock>) => addCommentMock(...args),
    canvasPeople: vi.fn(() => Promise.resolve([])),
    addCanvasComment: vi.fn(() => Promise.resolve({})),
    replyComment: vi.fn(() => Promise.resolve({})),
    resolveComment: vi.fn(() => Promise.resolve({})),
    retryComment: vi.fn(() => Promise.resolve({})),
    updateFrame: vi.fn(() => Promise.resolve({})),
    setToken: vi.fn(() => Promise.resolve({ tokens: [] })),
    createTokens: vi.fn(() => Promise.resolve({ results: [], tokens: [] })),
    setTokenThemes: vi.fn(() => Promise.resolve({ themes: [], tokens: [] })),
    deleteToken: vi.fn(() => Promise.resolve({ ok: true, tokens: [] })),
    canvasLibrary: vi.fn(() => Promise.resolve(null)),
    listWorkspaceLibraries: vi.fn(() => Promise.resolve([])),
  },
  ApiError: class extends Error {},
  errorMessage: (_err: unknown, fallback: string) => fallback,
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { useStore } = await import('../src/lib/store')
const { FrameView } = await import('../src/components/FrameView')
const { ElementPanel } = await import('../src/components/ElementPanel')
const { LayersPanel } = await import('../src/components/LayersPanel')
const { TokensSection } = await import('../src/components/TokensPanel')
const { CanvasComments } = await import('../src/components/CanvasComments')
const { CommentThread } = await import('../src/components/CommentPopovers')
const { TooltipProvider } = await import('../src/components/ui/tooltip')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PNG_LIGHT = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG_DARK = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const PNG_UPDATED = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg=='
const SHA_INITIAL = 'a'.repeat(64)
const SHA_UPDATED = 'b'.repeat(64)

const OUTER_REF: SourceRef = {
  file: 'app/src/main/java/com/example/ui/Screen.kt',
  line: 10,
  composable: 'Column',
  nodeId: 'Screen.kt:10:Column#0',
  boundsPx: { left: 0, top: 0, right: 600, bottom: 800 },
  imageWidthPx: 600,
  imageHeightPx: 800,
}

const CARD_REF: SourceRef = {
  file: 'app/src/main/java/com/example/ui/Screen.kt',
  line: 18,
  composable: 'BurstCard',
  nodeId: 'Screen.kt:18:BurstCard#0',
  boundsPx: { left: 60, top: 120, right: 540, bottom: 360 },
  imageWidthPx: 600,
  imageHeightPx: 800,
}

const SAMPLE_TOKENS: TokenPayload = TokenPayloadSchema.parse({
  schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
  tokens: {
    'color.primary.light': '#2457A7',
    TemplateLightPrimary: '#2457A7',
    TemplateDarkPrimary: '#AAC7FF',
    'spacing.cardPadding': '16.dp',
    'radius.card': '12.dp',
  },
  schemes: {
    light: { primary: '#2457A7', background: '#FFFFFF' },
    dark: { primary: '#AAC7FF', background: '#121316' },
  },
  spacingDp: { cardPadding: 16, sectionGap: 12 },
  cornerRadiusDp: { card: 12 },
})

function makeRenderResponse(themeMode: 'light' | 'dark'): RenderResponse {
  return {
    schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
    commitSha: '1111111111111111111111111111111111111111',
    dirtyTree: false,
    previewId: 'com.example.ui.ScreenKt.BurstPreview',
    themeMode,
    imageWidthPx: 600,
    imageHeightPx: 800,
    renderPngBase64: themeMode === 'dark' ? PNG_DARK : PNG_LIGHT,
    sourceRefs: [OUTER_REF, CARD_REF],
    telemetry: {
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      syncMs: 12,
      psiScanMs: 8,
      compileMs: 120,
      layoutlibRenderMs: 24,
      totalReloadMs: 164,
      overrideFastPathMs: null,
      lintMs: 6,
      heapUsedMb: 128,
      moduleCount: 1,
      uiLocCount: 220,
      cacheHit: true,
      coalescedCount: 0,
      conflictCount: 0,
    },
  }
}

let workerServer: http.Server
let workerBaseUrl: string
let nextOverrideOutcome: PatchOutcome = 'OWNED'
let failRenderPreviewId: string | null = null
let lastRenderRequest: { themeMode?: string } | null = null
let lastOverrideRequest: { property?: string; value?: string; nodeId?: string } | null = null

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array))
  return Buffer.concat(chunks).toString('utf8')
}

beforeAll(async () => {
  workerServer = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept')
    res.setHeader('Connection', 'close')
    if (req.method === 'OPTIONS') {
      res.statusCode = 204
      res.end()
      return
    }
    const raw = await readBody(req)
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    if (req.method === 'POST' && req.url === '/render') {
      lastRenderRequest = { themeMode: String(body.themeMode ?? '') }
      if (failRenderPreviewId === '*' || (failRenderPreviewId && body.previewId === failRenderPreviewId)) {
        res.statusCode = 500
        res.end(JSON.stringify({ error: 'worker render failed' }))
        return
      }
      const mode = body.themeMode === 'dark' ? 'dark' : 'light'
      res.statusCode = 200
      res.end(JSON.stringify(makeRenderResponse(mode)))
      return
    }
    if (req.method === 'POST' && req.url === '/override') {
      lastOverrideRequest = {
        property: String(body.property ?? ''),
        value: String(body.value ?? ''),
        nodeId: String(body.nodeId ?? ''),
      }
      if (nextOverrideOutcome === 'OWNED') {
        res.statusCode = 200
        res.end(
          JSON.stringify({
            schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
            status: 'APPLIED',
            renderPngBase64: PNG_UPDATED,
            overrideFastPathMs: 84.2,
            patchOutcome: 'OWNED',
            reason: null,
            updatedSha256: SHA_UPDATED,
          }),
        )
        return
      }
      res.statusCode = nextOverrideOutcome === 'CONFLICT_SHA_MISMATCH' ? 409 : 422
      res.end(
        JSON.stringify({
          schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
          status: 'REJECTED',
          renderPngBase64: null,
          overrideFastPathMs: null,
          patchOutcome: nextOverrideOutcome,
          reason: `Rejected due to ${nextOverrideOutcome}`,
          updatedSha256: null,
        }),
      )
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  })
  await new Promise<void>((resolve) => workerServer.listen(0, '127.0.0.1', () => resolve()))
  const addr = workerServer.address() as AddressInfo
  workerBaseUrl = `http://127.0.0.1:${addr.port}`
})

afterAll(async () => {
  workerServer.closeAllConnections?.()
  await new Promise<void>((resolve, reject) => workerServer.close((err) => (err ? reject(err) : resolve())))
})

function makeCanvas(): { canvas: Canvas; composeFrame: Frame; webFrame: Frame } {
  const composeFrame: Frame = {
    id: 'f-compose',
    canvasId: 'c-ext-renderer',
    name: 'Compose Preview',
    x: 0,
    y: 0,
    width: 300,
    height: 400,
    html: '',
    createdAt: 1,
    updatedAt: 1,
    updatedBy: 'Tester',
  }
  const webFrame: Frame = {
    id: 'f-web',
    canvasId: 'c-ext-renderer',
    name: 'Web Hero',
    x: 360,
    y: 0,
    width: 300,
    height: 400,
    html: '<html><body><section class="hero"><h1>Hello web</h1></section></body></html>',
    createdAt: 2,
    updatedAt: 2,
    updatedBy: 'Tester',
  }
  const canvas: Canvas = {
    id: 'c-ext-renderer',
    name: 'External Renderer Canvas',
    createdAt: 1,
    updatedAt: 1,
    frames: [composeFrame, webFrame],
    tokens: [],
    tokenThemes: [],
  }
  return { canvas, composeFrame, webFrame }
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
  act(() => {
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('External Renderer V0.5 Slice 2 UI panels', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    addCommentMock.mockClear()
    nextOverrideOutcome = 'OWNED'
    failRenderPreviewId = null
    lastRenderRequest = null
    lastOverrideRequest = null
    const { canvas } = makeCanvas()
    useStore.getState().setCanvas(canvas)
    useStore.getState().setComments([])
    useStore.getState().setTool('select')
    useStore.getState().select(null)
    useStore.getState().pickElement(null)
    useStore.getState().setExternalRendererFrame(
      'f-compose',
      externalRendererFrameStateFromRender(makeRenderResponse('light'), {
        workerBaseUrl,
        fileSha256ByPath: { [CARD_REF.file]: SHA_INITIAL },
      }),
    )
    useStore.getState().setExternalRendererTokens(SAMPLE_TOKENS)
    useStore.getState().setExternalRendererThemeMode('light')

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('renders Compose PNG with scaled hit-test -> sourceRef comment composer & persistence, keeping HTML iframe untouched', async () => {
    const { composeFrame, webFrame } = makeCanvas()
    act(() =>
      root.render(
        <TooltipProvider>
          <FrameView frame={composeFrame} layoutZoom={1} />
          <FrameView frame={webFrame} layoutZoom={1} />
        </TooltipProvider>,
      ),
    )

    /* Compose frame renders PNG (object-contain) + hit overlay + neutral title badge with zero iframe; web frame keeps its iframe without badge */
    const composeImg = container.querySelector<HTMLImageElement>('[data-testid="external-renderer-image"]')
    expect(composeImg).not.toBeNull()
    expect(composeImg?.className).toContain('object-contain')
    expect(composeImg?.className).not.toContain('object-fill')
    expect(container.querySelectorAll('[data-testid="external-renderer-frame-badge"]')).toHaveLength(1)
    expect(container.querySelector('[data-testid="external-renderer-frame-badge"]')?.textContent).toBe('Compose')
    expect(container.querySelector('[data-testid="external-renderer-surface"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="external-renderer-hit-overlay"]')).not.toBeNull()
    expect(container.querySelectorAll('iframe[data-doop-frame]').length).toBe(1)

    /* Proportional density auto-size preserves wide preview ratios (e.g. 1000x397) and object-contain hit-testing */
    const bannerSize = externalRendererFrameSize(1000, 397)
    expect(bannerSize).toEqual({ width: 364, height: 145 })
    expect(
      resolveSourceAtDisplayPoint(
        182,
        72,
        364,
        145,
        [
          {
            ...CARD_REF,
            boundsPx: { left: 0, top: 0, right: 1000, bottom: 397 },
            imageWidthPx: 1000,
            imageHeightPx: 397,
          },
        ],
        1000,
        397,
      )?.nodeId,
    ).toBe(CARD_REF.nodeId)
    expect(
      sourceRefDisplayRect(
        {
          ...CARD_REF,
          boundsPx: { left: 0, top: 0, right: 1000, bottom: 397 },
          imageWidthPx: 1000,
          imageHeightPx: 397,
        },
        364,
        320,
      ),
    ).toMatchObject({ x: 0, width: 364 })

    /* Click Compose surface with Comment tool at display (100, 100) -> PNG (200, 200) -> BurstCard */
    const surfaces = container.querySelectorAll<HTMLElement>('[data-frame-surface]')
    const composeSurface = surfaces[0]!
    vi.spyOn(composeSurface, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 300,
      bottom: 400,
      width: 300,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    act(() => useStore.getState().setTool('comment'))
    act(() => {
      composeSurface.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 100 }),
      )
    })

    const badge = container.querySelector('[data-testid="comment-source-ref-badge"]')
    expect(badge?.textContent).toBe(formatSourceRef(CARD_REF))

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!
    setInputValue(textarea, 'Tighten card padding')
    const postBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Post',
    )!
    await act(async () => {
      postBtn.click()
      await Promise.resolve()
    })

    expect(addCommentMock).toHaveBeenCalledTimes(1)
    expect(addCommentMock).toHaveBeenCalledWith(
      'f-compose',
      expect.objectContaining({
        text: 'Tighten card padding',
        sourceRef: CARD_REF,
      }),
    )
    expect(addCommentMock.mock.calls[0]?.[1]?.selector).toBeUndefined()
  })

  it('displays sourceRef badge in CommentThread and CanvasComments composer', () => {
    const commentWithRef: ElementComment = {
      id: 'c-1',
      canvasId: 'c-ext-renderer',
      frameId: 'f-compose',
      snippet: formatSourceRef(CARD_REF),
      text: 'Check elevation',
      x: 100,
      y: 100,
      from: 'Tester',
      at: 1,
      sourceRef: CARD_REF,
    }
    act(() =>
      root.render(
        <TooltipProvider>
          <CommentThread thread={[commentWithRef]} onReply={async () => {}} onResolve={() => {}} onRetry={() => {}} />
          <CanvasComments
            composeAt={{
              x: 40,
              y: 40,
              placement: { side: 'right', shift: 0 },
              at: 1,
              sourceRef: CARD_REF,
            }}
            onComposeDone={() => {}}
          />
        </TooltipProvider>,
      ),
    )

    expect(container.querySelector('[data-testid="comment-thread-source-ref"]')?.textContent).toBe(
      formatSourceRef(CARD_REF),
    )
    expect(container.querySelector('[data-testid="comment-source-ref-badge"]')?.textContent).toBe(
      formatSourceRef(CARD_REF),
    )
  })

  it('applies OWNED override < 1.0s and renders fail-closed non-editable badge for all 6 non-OWNED outcomes without mutating state', async () => {
    const { composeFrame } = makeCanvas()
    const selector = externalRendererSelectorForNode(CARD_REF.nodeId)
    act(() =>
      root.render(
        <TooltipProvider>
          <ElementPanel frame={composeFrame} selector={selector} />
        </TooltipProvider>,
      ),
    )

    expect(container.querySelector('[data-testid="external-renderer-element-panel"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="external-renderer-element-source-ref"]')?.textContent).toBe(
      'Screen.kt:18',
    )
    expect(container.querySelector('[data-testid="external-renderer-override-guidance"]')).not.toBeNull()

    /* Inputs start empty with placeholders instead of misleading hardcoded defaults */
    const paddingInput = container.querySelector<HTMLInputElement>(
      '[data-testid="external-renderer-override-padding"]',
    )!
    expect(paddingInput.value).toBe('')
    /* BurstCard is a leaf: Spacing and Alignment are not offered, Padding still is */
    expect(container.querySelector('[data-testid="external-renderer-override-spacing"]')).toBeNull()
    expect(container.textContent).toContain('Spacing and Alignment apply to layout containers only.')

    /* Invalid dp input fails client-side validation cleanly without dispatching /override */
    setInputValue(paddingInput, '12.5.dp')
    const applyBtn = container.querySelector<HTMLButtonElement>('[data-testid="external-renderer-apply-padding"]')!
    await act(async () => {
      applyBtn.click()
      await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="external-renderer-override-error"]')?.textContent).toMatch(
      /integer dp literal/i,
    )
    expect(lastOverrideRequest).toBeNull()

    /* Bare integer dp input normalizes ('24' -> '24.dp') and OWNED apply updates PNG, SHA-256, applied overrides, and latency badge */
    setInputValue(paddingInput, '24')
    await act(async () => {
      applyBtn.click()
      await new Promise((r) => setTimeout(r, 250))
    })

    expect(lastOverrideRequest).toEqual({
      property: 'padding',
      value: '24.dp',
      nodeId: CARD_REF.nodeId,
    })
    expect(paddingInput.value).toBe('24.dp')
    const afterOwned = useStore.getState().externalRendererFramesById['f-compose']!
    expect(afterOwned.renderPngBase64).toBe(PNG_UPDATED)
    expect(afterOwned.fileSha256ByPath[CARD_REF.file]).toBe(SHA_UPDATED)
    expect(afterOwned.appliedOverridesByNodeId[CARD_REF.nodeId]?.padding).toBe('24.dp')
    expect(container.querySelector('[data-testid="external-renderer-fast-path-ms"]')?.textContent).toContain('84 ms')
    expect(container.querySelector('[data-testid="external-renderer-non-editable-badge"]')).toBeNull()

    /* Pre-applied alignment sends full Compose Alignment.* qualifier */
    useStore.getState().patchExternalRendererFrame('f-compose', {
      appliedOverridesByNodeId: {
        ...useStore.getState().externalRendererFramesById['f-compose']!.appliedOverridesByNodeId,
        [OUTER_REF.nodeId]: {
          ...useStore.getState().externalRendererFramesById['f-compose']!.appliedOverridesByNodeId[OUTER_REF.nodeId],
          alignment: 'Alignment.CenterHorizontally',
        },
      },
    })
    act(() => {
      root.render(
        <TooltipProvider>
          <ElementPanel frame={composeFrame} selector={externalRendererSelectorForNode(OUTER_REF.nodeId)} />
        </TooltipProvider>,
      )
    })
    act(() => {
      root.render(
        <TooltipProvider>
          <ElementPanel frame={composeFrame} selector={externalRendererSelectorForNode(OUTER_REF.nodeId)} />
        </TooltipProvider>,
      )
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="external-renderer-apply-alignment"]')!.click()
      await new Promise((r) => setTimeout(r, 40))
    })
    expect(lastOverrideRequest).toEqual({
      property: 'alignment',
      value: 'Alignment.CenterHorizontally',
      nodeId: OUTER_REF.nodeId,
    })

    act(() => {
      root.render(
        <TooltipProvider>
          <ElementPanel frame={composeFrame} selector={selector} />
        </TooltipProvider>,
      )
    })
    /* All 6 non-OWNED outcomes render fail-closed non-editable badge with zero state mutation */
    const nonOwnedOutcomes = PATCH_OUTCOMES.filter((outcome) => outcome !== 'OWNED')
    expect(nonOwnedOutcomes).toHaveLength(6)
    for (const outcome of nonOwnedOutcomes) {
      nextOverrideOutcome = outcome
      const paddingOverride = container.querySelector<HTMLInputElement>(
        '[data-testid="external-renderer-override-padding"]',
      )!
      setInputValue(paddingOverride, '20.dp')
      const applyPadding = container.querySelector<HTMLButtonElement>(
        '[data-testid="external-renderer-apply-padding"]',
      )!
      await act(async () => {
        applyPadding.click()
        await new Promise((r) => setTimeout(r, 40))
      })

      const badge = container.querySelector<HTMLElement>('[data-testid="external-renderer-non-editable-badge"]')
      expect(badge).not.toBeNull()
      expect(badge?.dataset.patchOutcome).toBe(outcome)
      expect(badge?.textContent).toContain(outcome)

      /* Local PNG, SHA, and appliedOverrides stay untouched */
      const live = useStore.getState().externalRendererFramesById['f-compose']!
      expect(live.renderPngBase64).toBe(PNG_UPDATED)
      expect(live.fileSha256ByPath[CARD_REF.file]).toBe(SHA_UPDATED)
      expect(live.appliedOverridesByNodeId[CARD_REF.nodeId]?.padding).toBe('24.dp')
    }
  })

  it('displays Compose sourceRef layer tree in LayersPanel while preserving HTML frame layers', async () => {
    await act(async () => {
      root.render(
        <TooltipProvider>
          <LayersPanel onAddFrame={() => {}} />
        </TooltipProvider>,
      )
      await Promise.resolve()
    })
    act(() => useStore.getState().select('f-compose'))

    expect(container.querySelector('[data-testid="external-renderer-layers-frame-badge"]')?.textContent).toBe('Compose')
    const composeRows = [...container.querySelectorAll<HTMLElement>('[data-testid="external-renderer-layer-row"]')]
    expect(composeRows.map((row) => row.dataset.nodeId)).toEqual([OUTER_REF.nodeId, CARD_REF.nodeId])
    expect(composeRows[1]?.textContent).toContain('BurstCard')
    expect(composeRows[1]?.textContent).toContain('Screen.kt:18')

    /* Clicking a Compose layer row selects that composable node */
    act(() => composeRows[1]!.click())
    expect(useStore.getState().selectedElement).toEqual({
      frameId: 'f-compose',
      selector: externalRendererSelectorForNode(CARD_REF.nodeId),
    })

    /* Sibling web/HTML frame still expands into its HTML layer tree */
    act(() => useStore.getState().select('f-web'))
    expect(container.textContent).toContain('section')
    expect(container.textContent).toContain('hero')
  })

  it('normalizes both property-name and dotted Compose token keys and toggles Android Light/Dark mode in TokensPanel', async () => {
    expect(formatComposeTokenKey('color.primary.light')).toBe('color.primary.light')
    expect(formatComposeTokenKey('TemplateLightPrimary')).toBe('template.light.primary')
    expect(normalizeComposeTokenEntry('TemplateLightPrimary', '#2457A7').group).toBe('color')

    act(() =>
      root.render(
        <TooltipProvider>
          <TokensSection />
        </TooltipProvider>,
      ),
    )

    expect(container.querySelector('[data-testid="external-renderer-tokens-section"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="external-renderer-mode-badge"]')?.textContent).toBe(
      'UI_MODE_NIGHT_NO',
    )
    expect(container.querySelector('[data-testid="external-renderer-mode-light"]')?.getAttribute('aria-checked')).toBe(
      'true',
    )

    /* Both dotted and property-name token keys render cleanly with raw key preserved */
    const tokenRows = [...container.querySelectorAll<HTMLElement>('[data-testid="external-renderer-token-row"]')]
    expect(tokenRows.map((el) => el.dataset.rawKey)).toContain('color.primary.light')
    expect(tokenRows.map((el) => el.dataset.rawKey)).toContain('TemplateLightPrimary')
    expect(container.textContent).toContain('template.light.primary')
    expect(container.textContent).toContain('#2457A7')

    /* Toggle to Dark mode (UI_MODE_NIGHT_YES) -> switches scheme and re-renders active Compose frame */
    const darkBtn = container.querySelector<HTMLButtonElement>('[data-testid="external-renderer-mode-dark"]')!
    await act(async () => {
      darkBtn.click()
      await new Promise((r) => setTimeout(r, 40))
    })

    expect(useStore.getState().externalRendererThemeModeValue).toBe('dark')
    expect(container.querySelector('[data-testid="external-renderer-mode-badge"]')?.textContent).toBe(
      'UI_MODE_NIGHT_YES',
    )
    expect(lastRenderRequest?.themeMode).toBe('dark')
    expect(useStore.getState().externalRendererFramesById['f-compose']?.renderPngBase64).toBe(PNG_DARK)
    expect(container.textContent).toContain('#121316')
  })

  it('keeps prior Android mode and leaves all Compose frames untouched when worker /render returns 500', async () => {
    /* Seed a second active Compose frame so we also verify multi-frame atomicity on partial failure */
    useStore
      .getState()
      .setExternalRendererFrame(
        'f-compose-2',
        externalRendererFrameStateFromRender(
          { ...makeRenderResponse('light'), previewId: 'com.example.ScreenKt.SecondaryPreview' },
          { workerBaseUrl, fileSha256ByPath: { [CARD_REF.file]: SHA_INITIAL } },
        ),
      )

    act(() =>
      root.render(
        <TooltipProvider>
          <TokensSection />
        </TooltipProvider>,
      ),
    )

    /* Single-frame and partial multi-frame failure: second preview returns 500 while first returns 200 */
    failRenderPreviewId = 'com.example.ScreenKt.SecondaryPreview'
    const darkBtn = container.querySelector<HTMLButtonElement>('[data-testid="external-renderer-mode-dark"]')!
    await act(async () => {
      darkBtn.click()
      await new Promise((r) => setTimeout(r, 40))
    })

    expect(useStore.getState().externalRendererThemeModeValue).toBe('light')
    expect(container.querySelector('[data-testid="external-renderer-mode-badge"]')?.textContent).toBe(
      'UI_MODE_NIGHT_NO',
    )
    expect(container.querySelector('[data-testid="external-renderer-mode-light"]')?.getAttribute('aria-checked')).toBe(
      'true',
    )
    expect(useStore.getState().externalRendererFramesById['f-compose']?.renderPngBase64).toBe(PNG_LIGHT)
    expect(useStore.getState().externalRendererFramesById['f-compose-2']?.renderPngBase64).toBe(PNG_LIGHT)

    /* Total failure on single frame also keeps light mode and PNG unchanged */
    useStore.getState().setExternalRendererFrame('f-compose-2', null)
    failRenderPreviewId = '*'
    await act(async () => {
      darkBtn.click()
      await new Promise((r) => setTimeout(r, 40))
    })

    expect(useStore.getState().externalRendererThemeModeValue).toBe('light')
    expect(container.querySelector('[data-testid="external-renderer-mode-badge"]')?.textContent).toBe(
      'UI_MODE_NIGHT_NO',
    )
    expect(useStore.getState().externalRendererFramesById['f-compose']?.renderPngBase64).toBe(PNG_LIGHT)
  })
})
