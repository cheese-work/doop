// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Canvas, Frame, SourceRef } from '../shared/types'

const SHA_1 = '1'.repeat(64)
const PNG_1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const FILE = 'app/src/main/java/com/example/TemplatePreview.kt'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { useStore } = await import('../src/lib/store')
const { RENDERER_SCHEMA_VERSION } = await import('../src/lib/api')
const TELEMETRY = {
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
}
const { ExternalRendererController } = await import('../src/lib/externalRendererController')

const SOURCE_REF: SourceRef = {
  file: FILE,
  line: 1,
  composable: 'Column',
  nodeId: 'TemplatePreview.kt:1:Column#0',
  boundsPx: { left: 0, top: 0, right: 1000, bottom: 800 },
  imageWidthPx: 1000,
  imageHeightPx: 800,
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

function makeCanvas(): Canvas {
  return {
    id: 'c-partial-1',
    name: 'Partial Canvas',
    createdAt: 1,
    updatedAt: 1,
    frames: [],
    tokens: [],
    tokenThemes: [],
  } as unknown as Canvas
}

const PREVIEWS = [
  {
    previewId: 'com.example.PreviewA',
    displayName: 'Preview A',
    file: FILE,
    composable: 'PreviewA',
    supportedThemes: ['light'],
    isFallback: false,
  },
  {
    previewId: 'com.example.PreviewB',
    displayName: 'Preview B',
    file: FILE,
    composable: 'PreviewB',
    supportedThemes: ['light'],
    isFallback: false,
  },
]

/**
 * Serves health/tokens/previews, and answers /render for PreviewB with `bResponse`.
 * `bResponse` may be a promise to simulate a delayed second render.
 */
function makeFetch(bResponse: () => Promise<Response>) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url.endsWith('/health')) {
      return jsonResponse({
        schemaVersion: RENDERER_SCHEMA_VERSION,
        status: 'ok',
        irPluginEnabled: true,
        nonRootUid: 1000,
        revision: 1,
        updatedAtEpochMs: 1000,
        previewCount: 2,
        lastReloadOk: true,
        lastReloadError: null,
      })
    }
    if (url.endsWith('/tokens')) {
      return jsonResponse({
        schemaVersion: RENDERER_SCHEMA_VERSION,
        tokens: {},
        schemes: { light: {}, dark: {} },
        spacingDp: {},
        cornerRadiusDp: {},
      })
    }
    if (url.endsWith('/previews')) {
      return jsonResponse({
        schemaVersion: RENDERER_SCHEMA_VERSION,
        revision: 1,
        updatedAtEpochMs: 1000,
        previews: PREVIEWS,
      })
    }
    if (url.endsWith('/render')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { previewId: string }
      if (body.previewId === 'com.example.PreviewB') return bResponse()
      return jsonResponse({
        schemaVersion: RENDERER_SCHEMA_VERSION,
        commitSha: 'a'.repeat(40),
        dirtyTree: false,
        previewId: body.previewId,
        themeMode: 'light',
        imageWidthPx: 1000,
        imageHeightPx: 800,
        renderPngBase64: PNG_1,
        sourceRefs: [SOURCE_REF],
        fileSha256ByPath: { [FILE]: SHA_1 },
        telemetry: TELEMETRY,
      })
    }
    return jsonResponse({ error: 'unexpected' }, 404)
  })
}

function renderOkB(): Promise<Response> {
  return Promise.resolve(
    jsonResponse({
      schemaVersion: RENDERER_SCHEMA_VERSION,
      commitSha: 'a'.repeat(40),
      dirtyTree: false,
      previewId: 'com.example.PreviewB',
      themeMode: 'light',
      imageWidthPx: 1000,
      imageHeightPx: 800,
      renderPngBase64: PNG_1,
      sourceRefs: [SOURCE_REF],
      fileSha256ByPath: { [FILE]: SHA_1 },
      telemetry: TELEMETRY,
    }),
  )
}

describe('Sync All places each frame as its render lands', () => {
  let nextId: number
  let createFrame: ReturnType<typeof vi.fn>

  beforeEach(() => {
    nextId = 1
    createFrame = vi.fn(
      async (canvasId: string, input: Partial<Frame> & { name: string }): Promise<Frame> =>
        ({
          id: `f-${nextId++}`,
          canvasId,
          name: input.name,
        }) as Frame,
    )
    useStore.getState().setCanvas(makeCanvas())
    useStore.getState().setComments([])
    useStore.getState().setExternalRendererTokens(null)
    useStore.getState().setExternalRendererThemeMode('light')
  })

  it('keeps the first frame placed while the second render is still in flight', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetchImpl = makeFetch(async () => {
      await gate
      return renderOkB()
    })
    const controller = new ExternalRendererController({
      fetchImpl,
      createFrame: createFrame as never,
      updateFrame: vi.fn(async () => {
        throw new Error('updateFrame should not run on a fresh sync')
      }) as never,
      getActiveCanvasId: () => 'c-partial-1',
      pollIntervalMs: 60_000_000,
    })

    const sync = controller.syncAll('c-partial-1')
    await vi.waitFor(() => expect(createFrame).toHaveBeenCalledTimes(1))
    // First frame exists on the canvas while B is still rendering.
    expect(useStore.getState().canvas?.frames.map((f) => f.name)).toEqual(['Preview A'])

    // The first frame's rendered content is published while B is still pending.
    const firstId = useStore.getState().canvas?.frames[0]?.id ?? ''
    expect(useStore.getState().externalRendererFrames()[firstId]?.renderPngBase64).toBe(PNG_1)
    expect(useStore.getState().externalRendererFrames()[firstId]?.sourceRefs).toEqual([SOURCE_REF])

    release?.()
    expect(await sync).toBe(true)
    expect(createFrame).toHaveBeenCalledTimes(2)
    expect(useStore.getState().canvas?.frames.map((f) => f.name)).toEqual(['Preview A', 'Preview B'])
  })

  it('keeps the completed first frame when the second render fails', async () => {
    const fetchImpl = makeFetch(async () => jsonResponse({ error: 'worker offline' }, 502))
    const controller = new ExternalRendererController({
      fetchImpl,
      createFrame: createFrame as never,
      updateFrame: vi.fn() as never,
      getActiveCanvasId: () => 'c-partial-1',
      pollIntervalMs: 60_000_000,
    })

    await controller.syncAll('c-partial-1').catch(() => false)

    expect(createFrame).toHaveBeenCalledTimes(1)
    expect(useStore.getState().canvas?.frames.map((f) => f.name)).toEqual(['Preview A'])
    // Content published before B failed survives the failure.
    const firstId = useStore.getState().canvas?.frames[0]?.id ?? ''
    expect(useStore.getState().externalRendererFrames()[firstId]?.renderPngBase64).toBe(PNG_1)
    expect(useStore.getState().externalRendererFrames()[firstId]?.sourceRefs).toEqual([SOURCE_REF])
  })

  it('republishes content onto an existing frame when Sync All runs again', async () => {
    const fetchImpl = makeFetch(renderOkB)
    const controller = new ExternalRendererController({
      fetchImpl,
      createFrame: createFrame as never,
      updateFrame: vi.fn(async (frameId: string) => ({ id: frameId }) as Frame) as never,
      getActiveCanvasId: () => 'c-partial-1',
      pollIntervalMs: 60_000_000,
    })

    expect(await controller.syncAll('c-partial-1')).toBe(true)
    const frameIds = useStore.getState().canvas?.frames.map((f) => f.id) ?? []
    expect(frameIds).toHaveLength(2)

    // Simulate a stale frame: content cleared, then a second sync must re-publish it onto the existing frame.
    useStore.getState().setExternalRendererFrame(frameIds[0] ?? '', null)
    expect(useStore.getState().externalRendererFrames()[frameIds[0] ?? '']).toBeUndefined()

    expect(await controller.syncAll('c-partial-1')).toBe(true)
    expect(createFrame).toHaveBeenCalledTimes(2)
    expect(useStore.getState().externalRendererFrames()[frameIds[0] ?? '']?.renderPngBase64).toBe(PNG_1)
    expect(useStore.getState().externalRendererFrames()[frameIds[1] ?? '']?.renderPngBase64).toBe(PNG_1)
  })
})
