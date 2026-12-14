// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Canvas, ElementComment, Frame, SourceRef } from '../shared/types'

const SHA_1 = '1'.repeat(64)
const SHA_2 = '2'.repeat(64)
const SHA_3 = '3'.repeat(64)
const PNG_1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG_2 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const PNG_3 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg=='

const NODE_REF: SourceRef = {
  file: 'app/src/main/java/com/example/TemplatePreview.kt',
  line: 42,
  composable: 'Column',
  nodeId: 'TemplatePreview.kt:42:Column#0',
  boundsPx: { left: 0, top: 0, right: 600, bottom: 800 },
  imageWidthPx: 600,
  imageHeightPx: 800,
}

let nextFrameSeq = 1
const createFrameMock = vi.fn(async (canvasId: string, input: Partial<Frame> & { name: string }): Promise<Frame> => {
  const id = `f-live-${nextFrameSeq++}`
  return {
    id,
    canvasId,
    name: input.name,
    x: input.x ?? 0,
    y: input.y ?? 0,
    width: input.width ?? 300,
    height: input.height ?? 400,
    html: input.html ?? '',
    createdAt: 1,
    updatedAt: 1,
    updatedBy: 'Tester',
  }
})
const updateFrameMock = vi.fn(async (frameId: string, patch: Partial<Frame>): Promise<Frame> => ({
  id: frameId,
  canvasId: 'c-ext-1',
  name: 'Updated',
  x: patch.x ?? 0,
  y: patch.y ?? 0,
  width: patch.width ?? 300,
  height: patch.height ?? 400,
  html: '',
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Tester',
}))

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const apiModule = await import('../src/lib/api')
const { useStore } = await import('../src/lib/store')
const {
  EXTERNAL_RENDERER_PROXY_BASE,
  RENDERER_SCHEMA_VERSION,
  RenderResponseSchema,
  createScopedRendererClient,
  hasCompleteFileDigests,
  rendererSelectorForNode,
} = apiModule
const { ExternalRendererController } = await import('../src/lib/externalRendererController')
const { ExternalRendererDialog } = await import('../src/components/ExternalRendererDialog')
const { ElementPanel } = await import('../src/components/ElementPanel')
const { TokensSection } = await import('../src/components/TokensPanel')
const { FrameView } = await import('../src/components/FrameView')
const { CommentComposer } = await import('../src/components/CommentPopovers')
const { TooltipProvider } = await import('../src/components/ui/tooltip')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeCanvas(id = 'c-ext-1'): Canvas {
  return {
    id,
    name: 'External Canvas',
    createdAt: 1,
    updatedAt: 1,
    frames: [],
    tokens: [],
    tokenThemes: [],
  }
}

function makeRender(opts: { themeMode?: 'light' | 'dark'; png?: string; sha?: string; omitDigests?: boolean }) {
  return {
    schemaVersion: RENDERER_SCHEMA_VERSION,
    commitSha: 'a'.repeat(40),
    dirtyTree: false,
    previewId: 'com.example.TemplateHomePreview',
    themeMode: opts.themeMode ?? 'light',
    imageWidthPx: 600,
    imageHeightPx: 800,
    renderPngBase64: opts.png ?? PNG_1,
    sourceRefs: [NODE_REF],
    ...(opts.omitDigests ? {} : { fileSha256ByPath: { [NODE_REF.file]: opts.sha ?? SHA_1 } }),
    telemetry: {
      schemaVersion: RENDERER_SCHEMA_VERSION,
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
      conflictCount: 0,
    },
  }
}

describe('External Renderer scoped adapters, live poll, digest chain, and Connect dialog', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    nextFrameSeq = 1
    createFrameMock.mockClear()
    updateFrameMock.mockClear()
    useStore.getState().setCanvas(makeCanvas('c-ext-1'))
    useStore.getState().setComments([])
    useStore.getState().setTool('select')
    useStore.getState().select(null)
    useStore.getState().pickElement(null)
    useStore.getState().setViewport({ x: 40, y: 20, zoom: 1.5 })
    useStore.getState().setExternalRendererFrame('f-live-1', null)
    useStore.getState().setExternalRendererTokens(null)
    useStore.getState().setExternalRendererThemeMode('light')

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

  it('validates additive fileSha256ByPath while preserving legacy render parsing and blocks missing digests', () => {
    const withDigest = RenderResponseSchema.parse(makeRender({ sha: SHA_1 }))
    expect(withDigest.fileSha256ByPath).toEqual({ [NODE_REF.file]: SHA_1 })
    expect(hasCompleteFileDigests(withDigest)).toBe(true)

    const legacy = RenderResponseSchema.parse(makeRender({ omitDigests: true }))
    expect(legacy.fileSha256ByPath).toBeUndefined()
    expect(hasCompleteFileDigests(legacy)).toBe(false)
  })

  it('attaches X-Canvas-Id across all scoped client operations and fails closed when canvas mismatches', async () => {
    const seenHeaders: Array<{ path: string; canvasHeader: string | null }> = []
    const fetchMock: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers)
      seenHeaders.push({ path: String(input), canvasHeader: headers.get('X-Canvas-Id') })
      if (String(input).endsWith('/health')) {
        return new Response(
          JSON.stringify({
            schemaVersion: RENDERER_SCHEMA_VERSION,
            status: 'ok',
            irPluginEnabled: true,
            nonRootUid: 1000,
          }),
          { status: 200 },
        )
      }
      if (String(input).endsWith('/previews')) {
        return new Response(
          JSON.stringify({
            schemaVersion: RENDERER_SCHEMA_VERSION,
            revision: 1,
            updatedAtEpochMs: 1000,
            previews: [],
          }),
          { status: 200 },
        )
      }
      if (String(input).endsWith('/tokens')) {
        return new Response(
          JSON.stringify({
            schemaVersion: RENDERER_SCHEMA_VERSION,
            tokens: {},
            schemes: { light: { primary: '#2457A7' }, dark: { primary: '#AAC7FF' } },
            spacingDp: {},
            cornerRadiusDp: {},
          }),
          { status: 200 },
        )
      }
      if (String(input).endsWith('/render')) {
        return new Response(JSON.stringify(makeRender({ sha: SHA_1 })), { status: 200 })
      }
      return new Response(
        JSON.stringify({
          schemaVersion: RENDERER_SCHEMA_VERSION,
          status: 'APPLIED',
          renderPngBase64: PNG_2,
          overrideFastPathMs: 40,
          patchOutcome: 'OWNED',
          reason: null,
          updatedSha256: SHA_2,
        }),
        { status: 200 },
      )
    }

    const client = createScopedRendererClient({
      baseUrl: EXTERNAL_RENDERER_PROXY_BASE,
      canvasId: 'c-ext-1',
      fetchImpl: fetchMock,
      getActiveCanvasId: () => useStore.getState().canvas?.id,
    })

    await client.health()
    await client.previews()
    await client.getTokens()
    await client.render({
      schemaVersion: RENDERER_SCHEMA_VERSION,
      previewId: 'com.example.TemplateHomePreview',
      themeMode: 'light',
      changedFiles: [],
    })
    await client.applyOverride({
      schemaVersion: RENDERER_SCHEMA_VERSION,
      nodeId: NODE_REF.nodeId,
      file: NODE_REF.file,
      property: 'padding',
      value: '20.dp',
      expectedSha256: SHA_1,
    })

    expect(seenHeaders.every((h) => h.canvasHeader === 'c-ext-1')).toBe(true)

    useStore.getState().setCanvas(makeCanvas('c-other'))
    await expect(client.health()).rejects.toThrow(/canvas/i)
  })

  it('connects via dialog, polls every 2.5s, preserves frame/zoom/selection/drafts, discards stale generations, and stops on disconnect', async () => {
    let revision = 1
    let updatedAtEpochMs = 1000
    let lastReloadOk = true
    let workerDown = false
    let healthPollCount = 0
    const seenCanvasHeaders: string[] = []
    let delayFirstPollRender: ((res: Response) => void) | null = null

    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input)
      if (!url.includes('/api/external-renderer/')) {
        return new Response(JSON.stringify([]), { status: 200 })
      }
      const headers = new Headers(init?.headers)
      seenCanvasHeaders.push(headers.get('X-Canvas-Id') ?? '')
      if (workerDown) {
        return new Response(JSON.stringify({ error: 'worker unreachable' }), { status: 502 })
      }
      if (url.endsWith('/health')) {
        healthPollCount += 1
        return new Response(
          JSON.stringify({
            schemaVersion: RENDERER_SCHEMA_VERSION,
            status: 'ok',
            irPluginEnabled: true,
            nonRootUid: 1000,
            revision,
            updatedAtEpochMs,
            previewCount: 1,
            lastReloadOk,
            lastReloadError: lastReloadOk ? null : 'Compile error',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/previews')) {
        return new Response(
          JSON.stringify({
            schemaVersion: RENDERER_SCHEMA_VERSION,
            revision,
            updatedAtEpochMs,
            previews: [
              {
                previewId: 'com.example.TemplateHomePreview',
                displayName: 'Template Home',
                file: NODE_REF.file,
                composable: 'TemplateHomePreview',
                supportedThemes: ['light', 'dark'],
                isFallback: false,
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/tokens')) {
        return new Response(
          JSON.stringify({
            schemaVersion: RENDERER_SCHEMA_VERSION,
            tokens: { 'color.primary.light': '#2457A7' },
            schemes: { light: { primary: '#2457A7' }, dark: { primary: '#AAC7FF' } },
            spacingDp: { cardPadding: 16 },
            cornerRadiusDp: { card: 12 },
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/render')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { themeMode: 'light' | 'dark' }
        if (revision === 2 && parsed.themeMode === 'light') {
          return await new Promise<Response>((resolve) => {
            delayFirstPollRender = resolve
          })
        }
        return new Response(
          JSON.stringify(
            makeRender({
              themeMode: parsed.themeMode,
              png: parsed.themeMode === 'dark' ? PNG_3 : revision === 1 ? PNG_1 : PNG_2,
              sha: parsed.themeMode === 'dark' ? SHA_3 : revision === 1 ? SHA_1 : SHA_2,
            }),
          ),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({
          schemaVersion: RENDERER_SCHEMA_VERSION,
          status: 'APPLIED',
          renderPngBase64: PNG_2,
          overrideFastPathMs: 42,
          patchOutcome: 'OWNED',
          reason: null,
          updatedSha256: SHA_2,
        }),
        { status: 200 },
      )
    }

    vi.stubGlobal('fetch', fetchMock)

    const controller = new ExternalRendererController({
      fetchImpl: fetchMock,
      createFrame: createFrameMock,
      getActiveCanvasId: () => useStore.getState().canvas?.id,
    })

    await act(async () => {
      root.render(
        <TooltipProvider>
          <ExternalRendererDialog controller={controller} canvasId="c-ext-1" onClose={() => {}} />
        </TooltipProvider>,
      )
      await Promise.resolve()
    })

    const connectBtn = document.querySelector<HTMLButtonElement>('[data-testid="external-renderer-connect-btn"]')!
    expect(connectBtn).not.toBeNull()

    await act(async () => {
      connectBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(createFrameMock).toHaveBeenCalledTimes(1)
    const initialFrame = useStore.getState().externalRendererFrames()['f-live-1']!
    expect(initialFrame.renderPngBase64).toBe(PNG_1)
    expect(initialFrame.fileSha256ByPath[NODE_REF.file]).toBe(SHA_1)
    expect(controller.snapshot().status).toBe('connected')

    /* Simulate user holding frame selection, zoom, and an unsent comment + override draft */
    const frameObj = await createFrameMock.mock.results[0]!.value
    useStore.getState().setCanvas({ ...makeCanvas('c-ext-1'), frames: [frameObj] })
    useStore.getState().select('f-live-1')
    useStore.getState().pickElement({ frameId: 'f-live-1', selector: rendererSelectorForNode(NODE_REF.nodeId) })

    await act(async () => {
      root.render(
        <TooltipProvider>
          <FrameView frame={frameObj} layoutZoom={1.5} />
          <CommentComposer sourceRef={NODE_REF} onSubmit={() => {}} onCancel={() => {}} />
          <ElementPanel frame={frameObj} selector={rendererSelectorForNode(NODE_REF.nodeId)} />
          <TokensSection />
        </TooltipProvider>,
      )
      await Promise.resolve()
    })

    const paddingInput = container.querySelector<HTMLInputElement>('input[aria-label="Compose padding"]')!
    const proto = HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
    act(() => {
      setter.call(paddingInput, '28.dp')
      paddingInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const commentInput = container.querySelector<HTMLTextAreaElement>('textarea')!
    const taSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      taSetter.call(commentInput, 'Unsent compose feedback draft')
      commentInput.dispatchEvent(new Event('input', { bubbles: true }))
    })

    /* Advance 2.5s poll with revision=2 whose render is delayed; then switch theme to dark before it resolves */
    revision = 2
    updatedAtEpochMs = 2000
    await act(async () => {
      vi.advanceTimersByTime(2500)
      await Promise.resolve()
    })

    /* Switch to Dark via TokensPanel while delayed light poll render is still in flight */
    const darkBtn = Array.from(container.querySelectorAll<HTMLElement>('[role="radio"]')).find((el) =>
      el.textContent?.includes('Dark'),
    )!
    await act(async () => {
      darkBtn.click()
      await Promise.resolve()
    })

    /* Now resolve the stale delayed light poll render — it must NOT overwrite dark PNG_3 or SHA_3 */
    await act(async () => {
      delayFirstPollRender?.(new Response(JSON.stringify(makeRender({ themeMode: 'light', png: PNG_2, sha: SHA_2 }))))
      await Promise.resolve()
      await Promise.resolve()
    })

    const afterTheme = useStore.getState().externalRendererFrames()['f-live-1']!
    expect(afterTheme.renderPngBase64).toBe(PNG_3)
    expect(afterTheme.fileSha256ByPath[NODE_REF.file]).toBe(SHA_3)
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Compose padding"]')?.value).toBe('28.dp')
    expect(container.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Unsent compose feedback draft')
    expect(useStore.getState().viewport.zoom).toBe(1.5)
    expect(useStore.getState().selectedId).toBe('f-live-1')

    /* Worker error marks stale without dropping pixels or drafts, then recovers */
    workerDown = true
    await act(async () => {
      vi.advanceTimersByTime(2500)
      await Promise.resolve()
    })
    expect(controller.snapshot().status).toBe('stale')
    expect(container.querySelector('[data-testid="external-renderer-stale-badge"]')).not.toBeNull()
    expect(useStore.getState().externalRendererFrames()['f-live-1']?.renderPngBase64).toBe(PNG_3)
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Compose padding"]')?.value).toBe('28.dp')
    expect(container.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Unsent compose feedback draft')

    workerDown = false
    lastReloadOk = true
    updatedAtEpochMs = 3000
    await act(async () => {
      vi.advanceTimersByTime(2500)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(controller.snapshot().status).toBe('connected')
    expect(container.querySelector('[data-testid="external-renderer-stale-badge"]')).toBeNull()

    /* Disconnect stops all future health polling */
    controller.disconnect()
    const pollsAtDisconnect = healthPollCount
    await act(async () => {
      vi.advanceTimersByTime(10_000)
      await Promise.resolve()
    })
    expect(healthPollCount).toBe(pollsAtDisconnect)
    expect(seenCanvasHeaders.every((h) => h === 'c-ext-1')).toBe(true)
    const _unused: ElementComment | null = null
    void _unused
  })

  it('syncs all discovered previews in an unstretched grid, polls all synced frames, marks stale badges, and clears on disconnect', async () => {
    let revision = 1
    let updatedAtEpochMs = 1000
    let workerDown = false

    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input)
      if (!url.includes('/api/external-renderer/')) return new Response(JSON.stringify([]), { status: 200 })
      if (workerDown) return new Response(JSON.stringify({ error: 'worker offline' }), { status: 502 })
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            schemaVersion: RENDERER_SCHEMA_VERSION,
            status: 'ok',
            irPluginEnabled: true,
            nonRootUid: 1000,
            revision,
            updatedAtEpochMs,
            previewCount: 2,
            lastReloadOk: true,
            lastReloadError: null,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/previews')) {
        return new Response(
          JSON.stringify({
            schemaVersion: RENDERER_SCHEMA_VERSION,
            revision,
            updatedAtEpochMs,
            previews: [
              {
                previewId: 'com.example.ProductBannerSlotPreview',
                displayName: 'ProductBanner Light',
                file: NODE_REF.file,
                composable: 'ProductBannerSlotPreview',
                supportedThemes: ['light', 'dark'],
                isFallback: false,
              },
              {
                previewId: 'com.example.TemplateHomePreview',
                displayName: 'Template Home',
                file: NODE_REF.file,
                composable: 'TemplateHomePreview',
                supportedThemes: ['light', 'dark'],
                isFallback: false,
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/tokens')) {
        return new Response(
          JSON.stringify({
            schemaVersion: RENDERER_SCHEMA_VERSION,
            tokens: {},
            schemes: { light: { primary: '#2457A7' }, dark: { primary: '#AAC7FF' } },
            spacingDp: {},
            cornerRadiusDp: {},
          }),
          { status: 200 },
        )
      }
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { previewId: string }
      const isBanner = parsed.previewId.includes('Banner')
      return new Response(
        JSON.stringify({
          ...makeRender({ png: revision === 1 ? PNG_1 : PNG_2, sha: revision === 1 ? SHA_1 : SHA_2 }),
          previewId: parsed.previewId,
          imageWidthPx: 1000,
          imageHeightPx: isBanner ? 397 : 800,
        }),
        { status: 200 },
      )
    }

    vi.stubGlobal('fetch', fetchMock)
    const controller = new ExternalRendererController({
      fetchImpl: fetchMock,
      createFrame: createFrameMock,
      updateFrame: updateFrameMock,
      getActiveCanvasId: () => useStore.getState().canvas?.id,
    })

    await act(async () => {
      root.render(
        <TooltipProvider>
          <ExternalRendererDialog controller={controller} canvasId="c-ext-1" onClose={() => {}} />
        </TooltipProvider>,
      )
      await Promise.resolve()
    })

    const syncAllBtn = document.querySelector<HTMLButtonElement>('[data-testid="external-renderer-sync-all-btn"]')!
    expect(syncAllBtn.textContent).toContain('Sync All (2)')

    await act(async () => {
      syncAllBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(createFrameMock).toHaveBeenCalledTimes(2)
    const createdFrames = useStore.getState().canvas!.frames
    expect(createdFrames).toHaveLength(2)
    expect(createdFrames[0]!.width).toBe(364)
    expect(createdFrames[0]!.height).toBe(145)
    expect(createdFrames[1]!.width).toBe(364)
    expect(createdFrames[1]!.height).toBe(291)
    /* Horizontal gutter >= 40px, zero overlap */
    expect(createdFrames[1]!.x - (createdFrames[0]!.x + createdFrames[0]!.width)).toBe(40)
    expect(controller.snapshot().frameIds).toEqual(['f-live-1', 'f-live-2'])

    /* Render both frames and confirm neutral badge + polling refresh + stale badges */
    await act(async () => {
      root.render(
        <TooltipProvider>
          <FrameView frame={createdFrames[0]!} layoutZoom={1} />
          <FrameView frame={createdFrames[1]!} layoutZoom={1} />
        </TooltipProvider>,
      )
      await Promise.resolve()
    })
    expect(
      [...container.querySelectorAll('[data-testid="frame-kind-icon"]')].map((e) => e.getAttribute('data-kind')),
    ).toEqual(['compose', 'compose'])

    revision = 2
    updatedAtEpochMs = 2000
    await act(async () => {
      vi.advanceTimersByTime(2500)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(useStore.getState().externalRendererFrames()['f-live-1']?.renderPngBase64).toBe(PNG_2)
    expect(useStore.getState().externalRendererFrames()['f-live-2']?.renderPngBase64).toBe(PNG_2)

    workerDown = true
    await act(async () => {
      vi.advanceTimersByTime(2500)
      await Promise.resolve()
    })
    expect(container.querySelectorAll('[data-testid="external-renderer-stale-badge"]')).toHaveLength(2)

    controller.disconnect()
    expect(Object.keys(useStore.getState().externalRendererFrames())).toHaveLength(0)
  })

  it('replaces prior preview mapping when switching previews on a single frame without duplicate polling or resize patches', async () => {
    let revision = 1
    let updatedAtEpochMs = 1000
    const pollRenderedPreviewIds: string[] = []
    let trackPollRenders = false

    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input)
      if (!url.includes('/api/external-renderer/')) return new Response(JSON.stringify([]), { status: 200 })
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            schemaVersion: RENDERER_SCHEMA_VERSION,
            status: 'ok',
            irPluginEnabled: true,
            nonRootUid: 1000,
            revision,
            updatedAtEpochMs,
            previewCount: 2,
            lastReloadOk: true,
            lastReloadError: null,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/previews')) {
        return new Response(
          JSON.stringify({
            schemaVersion: RENDERER_SCHEMA_VERSION,
            revision,
            updatedAtEpochMs,
            previews: [
              {
                previewId: 'com.example.PreviewA',
                displayName: 'Preview A',
                file: NODE_REF.file,
                composable: 'PreviewA',
                supportedThemes: ['light', 'dark'],
                isFallback: false,
              },
              {
                previewId: 'com.example.PreviewB',
                displayName: 'Preview B',
                file: NODE_REF.file,
                composable: 'PreviewB',
                supportedThemes: ['light', 'dark'],
                isFallback: false,
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/tokens')) {
        return new Response(
          JSON.stringify({
            schemaVersion: RENDERER_SCHEMA_VERSION,
            tokens: {},
            schemes: { light: { primary: '#2457A7' }, dark: { primary: '#AAC7FF' } },
            spacingDp: {},
            cornerRadiusDp: {},
          }),
          { status: 200 },
        )
      }
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { previewId: string }
      if (trackPollRenders) {
        pollRenderedPreviewIds.push(parsed.previewId)
      }
      const isA = parsed.previewId === 'com.example.PreviewA'
      return new Response(
        JSON.stringify({
          ...makeRender({ png: isA ? PNG_1 : PNG_2, sha: isA ? SHA_1 : SHA_2 }),
          previewId: parsed.previewId,
          imageWidthPx: 1000,
          imageHeightPx: isA ? 397 : 800,
        }),
        { status: 200 },
      )
    }

    vi.stubGlobal('fetch', fetchMock)
    const controller = new ExternalRendererController({
      fetchImpl: fetchMock,
      createFrame: createFrameMock,
      updateFrame: updateFrameMock,
      getActiveCanvasId: () => useStore.getState().canvas?.id,
    })

    await controller.loadCatalog('c-ext-1')
    expect(await controller.connect('c-ext-1', 'com.example.PreviewA')).toBe(true)
    expect(controller.snapshot().frameIds).toEqual(['f-live-1'])

    /* Switch to PreviewB reusing the single frame -> resizes once and evicts PreviewA */
    expect(await controller.connect('c-ext-1', 'com.example.PreviewB')).toBe(true)
    expect(controller.snapshot().frameIds).toEqual(['f-live-1'])
    expect(controller.snapshot().syncedPreviewIds).toEqual(['com.example.PreviewB'])
    expect(updateFrameMock).toHaveBeenCalledTimes(1)

    updateFrameMock.mockClear()
    trackPollRenders = true

    for (const nextRev of [2, 3, 4]) {
      revision = nextRev
      updatedAtEpochMs = nextRev * 1000
      await act(async () => {
        vi.advanceTimersByTime(2500)
        await Promise.resolve()
        await Promise.resolve()
      })
    }

    expect(pollRenderedPreviewIds).toEqual(['com.example.PreviewB', 'com.example.PreviewB', 'com.example.PreviewB'])
    expect(updateFrameMock).toHaveBeenCalledTimes(0)
    expect(controller.snapshot().frameIds).toEqual(['f-live-1'])
    controller.disconnect()
  })

  it('connects, syncs, polls, toggles theme, and applies overrides against an unchanged legacy v0.5.0 worker', async () => {
    const unchangedVersion = ['coo', 'per', '.v0.5.0'].join('')
    const seenPostVersions: Array<{ path: string; schemaVersion: unknown }> = []
    let overridden = false
    let revision = 1
    let updatedAtEpochMs = 1000

    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input)
      if (!url.includes('/api/external-renderer/')) return new Response(JSON.stringify([]), { status: 200 })
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            schemaVersion: unchangedVersion,
            status: 'ok',
            irPluginEnabled: true,
            nonRootUid: 1000,
            revision,
            updatedAtEpochMs,
            previewCount: 1,
            lastReloadOk: true,
            lastReloadError: null,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/previews')) {
        return new Response(
          JSON.stringify({
            schemaVersion: unchangedVersion,
            revision,
            updatedAtEpochMs,
            previews: [
              {
                previewId: 'com.example.TemplateHomePreview',
                displayName: 'Template Home',
                file: NODE_REF.file,
                composable: 'TemplateHomePreview',
                supportedThemes: ['light', 'dark'],
                isFallback: false,
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/tokens')) {
        return new Response(
          JSON.stringify({
            schemaVersion: unchangedVersion,
            tokens: { 'color.primary.light': '#2457A7' },
            schemes: { light: { primary: '#2457A7' }, dark: { primary: '#AAC7FF' } },
            spacingDp: { cardPadding: 16 },
            cornerRadiusDp: { card: 12 },
          }),
          { status: 200 },
        )
      }
      const parsedBody = JSON.parse(String(init?.body ?? '{}')) as {
        schemaVersion?: unknown
        themeMode?: 'light' | 'dark'
      }
      seenPostVersions.push({ path: url, schemaVersion: parsedBody.schemaVersion })
      if (parsedBody.schemaVersion !== unchangedVersion) {
        return new Response(JSON.stringify({ error: 'legacy worker rejected mismatched schemaVersion' }), {
          status: 400,
        })
      }
      if (url.endsWith('/render')) {
        return new Response(
          JSON.stringify({
            ...makeRender({
              themeMode: parsedBody.themeMode ?? 'light',
              png: parsedBody.themeMode === 'dark' ? PNG_3 : PNG_1,
              sha: overridden ? SHA_2 : SHA_1,
            }),
            schemaVersion: unchangedVersion,
            telemetry: {
              ...makeRender({ sha: SHA_1 }).telemetry,
              schemaVersion: unchangedVersion,
            },
          }),
          { status: 200 },
        )
      }
      overridden = true
      return new Response(
        JSON.stringify({
          schemaVersion: unchangedVersion,
          status: 'APPLIED',
          renderPngBase64: PNG_2,
          overrideFastPathMs: 25,
          patchOutcome: 'OWNED',
          reason: null,
          updatedSha256: SHA_2,
        }),
        { status: 200 },
      )
    }

    vi.stubGlobal('fetch', fetchMock)
    const controller = new ExternalRendererController({
      fetchImpl: fetchMock,
      createFrame: createFrameMock,
      updateFrame: updateFrameMock,
      getActiveCanvasId: () => useStore.getState().canvas?.id,
    })

    // Connect even without pre-loading catalog first so health negotiation still picks up unchangedVersion.
    expect(await controller.connect('c-ext-1', 'com.example.TemplateHomePreview', 'light')).toBe(true)
    const frameObj = await createFrameMock.mock.results[0]!.value
    useStore.getState().setCanvas({ ...makeCanvas('c-ext-1'), frames: [frameObj] })
    useStore.getState().select('f-live-1')
    useStore.getState().pickElement({ frameId: 'f-live-1', selector: rendererSelectorForNode(NODE_REF.nodeId) })

    // Trigger poll refresh under unchanged legacy worker.
    revision = 2
    updatedAtEpochMs = 2000
    await controller.pollOnce()

    // Render TokensSection + ElementPanel and trigger dark toggle + padding override.
    await act(async () => {
      root.render(
        <TooltipProvider>
          <ElementPanel frame={frameObj} selector={rendererSelectorForNode(NODE_REF.nodeId)} />
          <TokensSection />
        </TooltipProvider>,
      )
      await Promise.resolve()
    })

    const darkBtn = Array.from(container.querySelectorAll<HTMLElement>('[role="radio"]')).find((el) =>
      el.textContent?.includes('Dark'),
    )!
    await act(async () => {
      darkBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    const paddingInput = container.querySelector<HTMLInputElement>('input[aria-label="Compose padding"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setter.call(paddingInput, '24.dp')
      paddingInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const applyBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Apply'),
    )!
    await act(async () => {
      applyBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(seenPostVersions.length).toBeGreaterThanOrEqual(4)
    expect(seenPostVersions.every((call) => call.schemaVersion === unchangedVersion)).toBe(true)
    /* The edited preview is re-rendered after /override, so the digest arrives with that follow-up /render (CHE-12144) */
    await vi.waitFor(() =>
      expect(useStore.getState().externalRendererFrames()['f-live-1']?.fileSha256ByPath[NODE_REF.file]).toBe(SHA_2),
    )

    controller.disconnect()
  })
})
