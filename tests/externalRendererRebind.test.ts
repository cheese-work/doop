// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Canvas, Frame } from '../shared/types'

const PREVIEW_ID = 'com.example.TemplateHomePreview'
const SHA_1 = '1'.repeat(64)
const PNG_1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { RENDERER_SCHEMA_VERSION } = await import('../src/lib/api')
const { useStore } = await import('../src/lib/store')
const { ExternalRendererController } = await import('../src/lib/externalRendererController')

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200 })
}

function fakeRendererFetch(): typeof fetch {
  return async (input) => {
    const url = String(input)
    if (url.endsWith('/health')) {
      return json({
        schemaVersion: RENDERER_SCHEMA_VERSION,
        status: 'ok',
        irPluginEnabled: true,
        nonRootUid: 1000,
        revision: 1,
        updatedAtEpochMs: 1000,
        previewCount: 1,
        lastReloadOk: true,
        lastReloadError: null,
      })
    }
    if (url.endsWith('/tokens')) {
      return json({
        schemaVersion: RENDERER_SCHEMA_VERSION,
        tokens: {},
        schemes: { light: { primary: '#2457A7' }, dark: { primary: '#AAC7FF' } },
        spacingDp: {},
        cornerRadiusDp: {},
      })
    }
    if (url.endsWith('/previews')) {
      return json({
        schemaVersion: RENDERER_SCHEMA_VERSION,
        revision: 1,
        updatedAtEpochMs: 1000,
        previews: [
          {
            previewId: PREVIEW_ID,
            displayName: 'Template Home',
            file: 'app/src/main/java/com/example/TemplatePreview.kt',
            composable: 'TemplateHome',
            supportedThemes: ['light', 'dark'],
          },
        ],
      })
    }
    if (url.endsWith('/render')) {
      return json({
        schemaVersion: RENDERER_SCHEMA_VERSION,
        commitSha: 'a'.repeat(40),
        dirtyTree: false,
        previewId: PREVIEW_ID,
        themeMode: 'light',
        imageWidthPx: 600,
        imageHeightPx: 800,
        renderPngBase64: PNG_1,
        sourceRefs: [],
        fileSha256ByPath: { 'app/src/main/java/com/example/TemplatePreview.kt': SHA_1 },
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
      })
    }
    return json({})
  }
}

function canvasWith(frames: Frame[]): Canvas {
  return { id: 'c-ext-1', name: 'External Canvas', createdAt: 1, updatedAt: 1, frames, tokens: [], tokenThemes: [] }
}

describe('External Renderer rebinds a live frame by preview id after reload', () => {
  beforeEach(() => {
    useStore.getState().setExternalRendererFrame('f-existing', null)
    useStore.getState().setExternalRendererConnectionState('idle', null, null, [])
  })

  it('reconnecting after a reload reuses the frame that already carries the preview id', async () => {
    const existing: Frame = {
      id: 'f-existing',
      canvasId: 'c-ext-1',
      name: 'Some Other Label',
      x: 0,
      y: 0,
      width: 300,
      height: 400,
      html: '',
      createdAt: 1,
      updatedAt: 1,
      updatedBy: 'Tester',
      externalPreviewId: PREVIEW_ID,
    }
    useStore.getState().setCanvas(canvasWith([existing]))

    const createFrame = vi.fn(async (): Promise<Frame> => {
      throw new Error('createFrame must not run on reconnect')
    })
    const controller = new ExternalRendererController({
      fetchImpl: fakeRendererFetch(),
      createFrame,
      getActiveCanvasId: () => 'c-ext-1',
      pollIntervalMs: 1_000_000,
    })

    const ok = await controller.connect('c-ext-1', PREVIEW_ID, 'light')

    expect(ok).toBe(true)
    expect(createFrame).not.toHaveBeenCalled()
    expect(controller.snapshot().frameId).toBe('f-existing')
    expect(useStore.getState().canvas?.frames.filter((f) => f.externalPreviewId === PREVIEW_ID)).toHaveLength(1)
  })

  it('a new connect creates the frame carrying the preview id', async () => {
    useStore.getState().setCanvas(canvasWith([]))
    const createFrame = vi.fn(async (canvasId: string, input: Partial<Frame> & { name: string }): Promise<Frame> => ({
      id: 'f-new',
      canvasId,
      name: input.name,
      x: 0,
      y: 0,
      width: 300,
      height: 400,
      html: '',
      createdAt: 1,
      updatedAt: 1,
      updatedBy: 'Tester',
      externalPreviewId: input.externalPreviewId,
    }))
    const controller = new ExternalRendererController({
      fetchImpl: fakeRendererFetch(),
      createFrame,
      getActiveCanvasId: () => 'c-ext-1',
      pollIntervalMs: 1_000_000,
    })

    await controller.connect('c-ext-1', PREVIEW_ID, 'light')

    expect(createFrame).toHaveBeenCalledTimes(1)
    expect(createFrame.mock.calls[0]![1]).toMatchObject({ externalPreviewId: PREVIEW_ID })
  })

  it('Sync All after a reload rebinds frames by preview id instead of duplicating them', async () => {
    const existing: Frame = {
      id: 'f-sync-existing',
      canvasId: 'c-ext-1',
      name: 'Some Other Label',
      x: 0,
      y: 0,
      width: 300,
      height: 400,
      html: '',
      createdAt: 1,
      updatedAt: 1,
      updatedBy: 'Tester',
      externalPreviewId: PREVIEW_ID,
    }
    useStore.getState().setCanvas(canvasWith([existing]))

    const createFrame = vi.fn(async (): Promise<Frame> => {
      throw new Error('createFrame must not run when the preview frame already exists')
    })
    const controller = new ExternalRendererController({
      fetchImpl: fakeRendererFetch(),
      createFrame,
      getActiveCanvasId: () => 'c-ext-1',
      pollIntervalMs: 1_000_000,
    })

    const ok = await controller.syncAll('c-ext-1', 'light')

    expect(ok).toBe(true)
    expect(createFrame).not.toHaveBeenCalled()
    expect(controller.snapshot().frameIds).toEqual(['f-sync-existing'])
    expect(useStore.getState().canvas?.frames.filter((f) => f.externalPreviewId === PREVIEW_ID)).toHaveLength(1)
  })

  it('a second viewer of the same canvas rebinds the existing frame by preview id on Sync All', async () => {
    const existing: Frame = {
      id: 'f-second-viewer',
      canvasId: 'c-ext-1',
      name: 'Shared Label',
      x: 0,
      y: 0,
      width: 300,
      height: 400,
      html: '',
      createdAt: 1,
      updatedAt: 1,
      updatedBy: 'Tester',
      externalPreviewId: PREVIEW_ID,
    }
    useStore.getState().setCanvas(canvasWith([existing]))

    const createFrame = vi.fn(async (): Promise<Frame> => {
      throw new Error('createFrame must not run for a second viewer')
    })
    const secondViewer = new ExternalRendererController({
      fetchImpl: fakeRendererFetch(),
      createFrame,
      getActiveCanvasId: () => 'c-ext-1',
      pollIntervalMs: 1_000_000,
    })

    const ok = await secondViewer.syncAll('c-ext-1', 'light')

    expect(ok).toBe(true)
    expect(createFrame).not.toHaveBeenCalled()
    expect(secondViewer.snapshot().frameIds).toEqual(['f-second-viewer'])
    expect(useStore.getState().canvas?.frames.filter((f) => f.externalPreviewId === PREVIEW_ID)).toHaveLength(1)
  })

  it('Sync All creates new frames carrying their preview id', async () => {
    useStore.getState().setCanvas(canvasWith([]))
    const createFrame = vi.fn(async (canvasId: string, input: Partial<Frame> & { name: string }): Promise<Frame> => ({
      id: 'f-sync-new',
      canvasId,
      name: input.name,
      x: 0,
      y: 0,
      width: 300,
      height: 400,
      html: '',
      createdAt: 1,
      updatedAt: 1,
      updatedBy: 'Tester',
      externalPreviewId: input.externalPreviewId,
    }))
    const controller = new ExternalRendererController({
      fetchImpl: fakeRendererFetch(),
      createFrame,
      getActiveCanvasId: () => 'c-ext-1',
      pollIntervalMs: 1_000_000,
    })

    await controller.syncAll('c-ext-1', 'light')

    expect(createFrame).toHaveBeenCalledTimes(1)
    expect(createFrame.mock.calls[0]![1]).toMatchObject({ externalPreviewId: PREVIEW_ID })
  })
})

describe('External Renderer keeps the saved preview binding in step with a preview switch', () => {
  const PREVIEW_B = 'com.example.TemplateDetailPreview'

  beforeEach(() => {
    useStore.getState().setExternalRendererFrame('f-1', null)
    useStore.getState().setExternalRendererConnectionState('idle', null, null, [])
  })

  it('A to B, reload, reconnect B reuses the one frame and keeps its binding on B', async () => {
    useStore.getState().setCanvas(canvasWith([]))
    const createFrame = vi.fn(async (canvasId: string, input: Partial<Frame> & { name: string }): Promise<Frame> => ({
      id: 'f-1',
      canvasId,
      name: input.name,
      x: 0,
      y: 0,
      width: 300,
      height: 400,
      html: '',
      createdAt: 1,
      updatedAt: 1,
      updatedBy: 'Tester',
      externalPreviewId: input.externalPreviewId,
    }))
    /* stands in for the server: the write lands on the canvas the next reload reads */
    const updateFrame = vi.fn(async (frameId: string, patch: Partial<Frame>): Promise<Frame> => {
      const canvas = useStore.getState().canvas!
      const frames = canvas.frames.map((f) => (f.id === frameId ? { ...f, ...patch } : f))
      useStore.getState().setCanvas({ ...canvas, frames })
      return frames.find((f) => f.id === frameId)!
    })
    const options = {
      fetchImpl: fakeRendererFetch(),
      createFrame,
      updateFrame,
      getActiveCanvasId: () => 'c-ext-1',
      pollIntervalMs: 1_000_000,
    }

    const beforeReload = new ExternalRendererController(options)
    expect(await beforeReload.connect('c-ext-1', PREVIEW_ID, 'light')).toBe(true)
    expect(await beforeReload.connect('c-ext-1', PREVIEW_B, 'light')).toBe(true)

    const framesAfterSwitch = useStore.getState().canvas!.frames
    expect(framesAfterSwitch).toHaveLength(1)
    expect(framesAfterSwitch[0]!.externalPreviewId).toBe(PREVIEW_B)

    /* reload: a new controller, the canvas as the server persisted it */
    createFrame.mockClear()
    const afterReload = new ExternalRendererController(options)
    expect(await afterReload.connect('c-ext-1', PREVIEW_B, 'light')).toBe(true)

    expect(createFrame).not.toHaveBeenCalled()
    expect(afterReload.snapshot().frameId).toBe('f-1')
    expect(useStore.getState().canvas!.frames).toHaveLength(1)
  })

  it('a rejected switch keeps preview A saved and visible, reports the failure, and a retry after reload reuses the frame', async () => {
    /* server state lives apart from the browser store: reload reads only what the server holds */
    const server = { frames: [] as Frame[], locked: false }
    const serverCanvas = (): Canvas => canvasWith(server.frames.map((f) => ({ ...f })))
    const reloadFromServer = () => useStore.getState().setCanvas(serverCanvas())
    const createFrame = vi.fn(async (canvasId: string, input: Partial<Frame> & { name: string }): Promise<Frame> => {
      const frame: Frame = {
        id: 'f-1',
        canvasId,
        name: input.name,
        x: 0,
        y: 0,
        width: 300,
        height: 400,
        html: '',
        createdAt: 1,
        updatedAt: 1,
        updatedBy: 'Tester',
        externalPreviewId: input.externalPreviewId,
      }
      server.frames.push(frame)
      return { ...frame }
    })
    const updateFrame = vi.fn(async (frameId: string, patch: Partial<Frame>): Promise<Frame> => {
      if (server.locked) throw new Error('Frame is locked')
      const target = server.frames.find((f) => f.id === frameId)!
      Object.assign(target, patch)
      return { ...target }
    })
    const options = {
      fetchImpl: fakeRendererFetch(),
      createFrame,
      updateFrame,
      getActiveCanvasId: () => 'c-ext-1',
      pollIntervalMs: 1_000_000,
    }

    useStore.getState().setCanvas(canvasWith([]))
    const first = new ExternalRendererController(options)
    expect(await first.connect('c-ext-1', PREVIEW_ID, 'light')).toBe(true)
    expect(server.frames).toHaveLength(1)

    /* the frame is locked on the server: the switch to B must not be reported as connected */
    server.locked = true
    expect(await first.connect('c-ext-1', PREVIEW_B, 'light')).toBe(false)
    expect(first.snapshot().status).toBe('error')
    expect(first.snapshot().frameId).toBe('f-1')
    expect(useStore.getState().canvas!.frames[0]!.externalPreviewId).toBe(PREVIEW_ID)
    expect(server.frames[0]!.externalPreviewId).toBe(PREVIEW_ID)

    /* reload while still locked: the frame comes back on A and A reconnects to the same frame */
    reloadFromServer()
    createFrame.mockClear()
    const afterRejectReload = new ExternalRendererController(options)
    expect(await afterRejectReload.connect('c-ext-1', PREVIEW_ID, 'light')).toBe(true)
    expect(createFrame).not.toHaveBeenCalled()
    expect(useStore.getState().canvas!.frames).toHaveLength(1)

    /* the lock clears: retrying B saves on the server first, then reload reuses the same frame */
    server.locked = false
    expect(await afterRejectReload.connect('c-ext-1', PREVIEW_B, 'light')).toBe(true)
    expect(server.frames[0]!.externalPreviewId).toBe(PREVIEW_B)

    reloadFromServer()
    createFrame.mockClear()
    const afterRetryReload = new ExternalRendererController(options)
    expect(await afterRetryReload.connect('c-ext-1', PREVIEW_B, 'light')).toBe(true)
    expect(createFrame).not.toHaveBeenCalled()
    expect(afterRetryReload.snapshot().frameId).toBe('f-1')
    expect(server.frames).toHaveLength(1)
  })
})
