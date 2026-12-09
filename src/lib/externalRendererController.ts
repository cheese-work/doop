import type { Frame } from '../../shared/types'
import {
  EXTERNAL_RENDERER_PROXY_BASE,
  RENDERER_SCHEMA_VERSION,
  RendererBridgeError,
  api,
  createScopedRendererClient,
  hasCompleteFileDigests,
  rendererFrameStateFromRender,
  type PreviewCatalogEntry,
  type ScopedRendererClient,
  type ThemeMode,
} from './api'
import { frameCenterPosition, stageViewportSize } from './framePlacement'
import { useStore, type ExternalRendererStatus } from './store'

export const EXTERNAL_RENDERER_POLL_MS = 2500

export interface ExternalRendererSnapshot {
  status: ExternalRendererStatus
  message: string | null
  previews: PreviewCatalogEntry[]
  selectedPreviewId: string
  themeMode: ThemeMode
  frameId: string | null
  canvasId: string | null
  revision: number | null
  updatedAtEpochMs: number | null
  lastSuccessAt: number | null
  busy: boolean
}

export interface ExternalRendererControllerOptions {
  fetchImpl?: typeof fetch
  createFrame?: (canvasId: string, input: Partial<Frame> & { name: string }) => Promise<Frame>
  getActiveCanvasId?: () => string | undefined
  pollIntervalMs?: number
}

export class ExternalRendererController {
  private readonly fetchImpl: typeof fetch
  private readonly createFrame: (canvasId: string, input: Partial<Frame> & { name: string }) => Promise<Frame>
  private readonly getActiveCanvasId: () => string | undefined
  private readonly pollIntervalMs: number
  private readonly listeners = new Set<() => void>()

  private opGen = 0
  private inFlight = false
  private pendingPoll = false
  private pollTimer: ReturnType<typeof setTimeout> | null = null
  private abortController: AbortController | null = null

  private state: ExternalRendererSnapshot = {
    status: 'idle',
    message: null,
    previews: [],
    selectedPreviewId: '',
    themeMode: 'light',
    frameId: null,
    canvasId: null,
    revision: null,
    updatedAtEpochMs: null,
    lastSuccessAt: null,
    busy: false,
  }

  constructor(options: ExternalRendererControllerOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
    this.createFrame = options.createFrame ?? api.createFrame
    this.getActiveCanvasId = options.getActiveCanvasId ?? (() => useStore.getState().canvas?.id)
    this.pollIntervalMs = options.pollIntervalMs ?? EXTERNAL_RENDERER_POLL_MS
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  snapshot = (): ExternalRendererSnapshot => this.state

  private emit(patch: Partial<ExternalRendererSnapshot>) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  private clearPollTimer() {
    if (this.pollTimer !== null) {
      clearTimeout(this.pollTimer)
      this.pollTimer = null
    }
  }

  private schedulePoll(gen: number) {
    this.clearPollTimer()
    if (gen !== this.opGen) return
    if (this.state.status !== 'connected' && this.state.status !== 'stale') return
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null
      if (gen === this.opGen) void this.pollOnce()
    }, this.pollIntervalMs)
  }

  private makeClient(canvasId: string, signal?: AbortSignal): ScopedRendererClient {
    const fetchFn = this.fetchImpl
    const fetchWithAbort: typeof fetch = (input, init) => {
      const combined = signal && init?.signal ? AbortSignal.any([signal, init.signal]) : (signal ?? init?.signal)
      return fetchFn(input, { ...init, ...(combined ? { signal: combined } : {}) })
    }
    return createScopedRendererClient({
      baseUrl: EXTERNAL_RENDERER_PROXY_BASE,
      canvasId,
      fetchImpl: fetchWithAbort,
      getActiveCanvasId: this.getActiveCanvasId,
    })
  }

  setSelectedPreviewId(previewId: string) {
    this.emit({ selectedPreviewId: previewId })
  }

  setThemeMode(themeMode: ThemeMode) {
    this.emit({ themeMode })
  }

  async loadCatalog(canvasId: string): Promise<void> {
    if (!canvasId || this.getActiveCanvasId() !== canvasId) return
    const hadFrame = this.state.frameId && this.state.canvasId === canvasId && this.state.status === 'connected'
    this.emit({
      canvasId,
      busy: true,
      ...(!hadFrame ? { status: 'loading_catalog', message: null } : {}),
    })
    const client = this.makeClient(canvasId)
    try {
      const [health, catalog] = await Promise.all([client.health(), client.previews()])
      if (this.getActiveCanvasId() !== canvasId) return
      const nextPreviewId = catalog.previews.some((p) => p.previewId === this.state.selectedPreviewId)
        ? this.state.selectedPreviewId
        : (catalog.previews[0]?.previewId ?? '')
      this.emit({
        previews: catalog.previews,
        selectedPreviewId: nextPreviewId,
        revision: health.revision ?? catalog.revision,
        updatedAtEpochMs: health.updatedAtEpochMs ?? catalog.updatedAtEpochMs,
        status: hadFrame ? 'connected' : 'idle',
        message: health.lastReloadOk === false ? (health.lastReloadError ?? 'Worker reload failed') : null,
        busy: false,
      })
    } catch (err) {
      if (this.getActiveCanvasId() !== canvasId) return
      if (err instanceof RendererBridgeError && err.httpStatus === 404) {
        this.emit({
          status: 'unavailable',
          message: 'External renderer is not configured on this server.',
          previews: [],
          busy: false,
        })
        return
      }
      this.emit({
        status: hadFrame ? 'stale' : 'error',
        message: err instanceof Error ? err.message : 'Unable to reach external renderer.',
        busy: false,
      })
    }
  }

  async connect(canvasId: string, previewId?: string, themeMode?: ThemeMode): Promise<boolean> {
    if (!canvasId || this.getActiveCanvasId() !== canvasId) return false
    const targetPreviewId = previewId ?? this.state.selectedPreviewId
    const targetTheme = themeMode ?? this.state.themeMode
    if (!targetPreviewId) {
      this.emit({ status: 'error', message: 'Select a preview before connecting.' })
      return false
    }

    this.opGen += 1
    const gen = this.opGen
    this.clearPollTimer()
    this.abortController?.abort()
    this.abortController = new AbortController()
    this.inFlight = true
    this.pendingPoll = false
    this.emit({
      canvasId,
      selectedPreviewId: targetPreviewId,
      themeMode: targetTheme,
      status: 'connecting',
      message: null,
      busy: true,
    })

    const client = this.makeClient(canvasId, this.abortController.signal)
    const store = useStore.getState()
    const storeGen = store.bumpExternalRendererGeneration()

    try {
      const [tokens, render, health] = await Promise.all([
        client.getTokens(),
        client.render({
          schemaVersion: RENDERER_SCHEMA_VERSION,
          previewId: targetPreviewId,
          themeMode: targetTheme,
          changedFiles: [],
        }),
        client.health(),
      ])
      if (gen !== this.opGen || this.getActiveCanvasId() !== canvasId) return false
      if (!hasCompleteFileDigests(render)) {
        this.emit({
          status: 'error',
          message: 'Render response is missing per-file SHA-256 digests required for safe overrides.',
          busy: false,
        })
        store.setExternalRendererConnectionState('error', this.state.message, this.state.frameId)
        return false
      }

      const previewMeta = this.state.previews.find((p) => p.previewId === targetPreviewId)
      const canvas = useStore.getState().canvas
      const existingFrame =
        this.state.frameId && canvas?.frames.some((f) => f.id === this.state.frameId)
          ? canvas.frames.find((f) => f.id === this.state.frameId)!
          : null

      let frameId = existingFrame?.id ?? null
      if (!frameId) {
        const displayWidth = Math.max(280, Math.min(420, Math.round(render.imageWidthPx / 2)))
        const displayHeight = Math.max(
          320,
          Math.round((displayWidth * render.imageHeightPx) / Math.max(1, render.imageWidthPx)),
        )
        const placement = frameCenterPosition(useStore.getState().viewport, stageViewportSize(), {
          width: displayWidth,
          height: displayHeight,
        })
        const created = await this.createFrame(canvasId, {
          name: previewMeta?.displayName ?? targetPreviewId.split('.').at(-1) ?? 'External Preview',
          html: '',
          x: placement.x,
          y: placement.y,
          pageId: useStore.getState().activePageId ?? undefined,
          width: displayWidth,
          height: displayHeight,
        })
        if (gen !== this.opGen || this.getActiveCanvasId() !== canvasId) return false
        frameId = created.id
        const latestCanvas = useStore.getState().canvas
        if (latestCanvas && latestCanvas.id === canvasId && !latestCanvas.frames.some((f) => f.id === created.id)) {
          useStore.getState().setCanvas({
            ...latestCanvas,
            frames: [...latestCanvas.frames, created],
          })
        }
      }

      if (useStore.getState().externalRendererGeneration !== storeGen) return false
      const liveStore = useStore.getState()
      liveStore.setExternalRendererFrame(
        frameId,
        rendererFrameStateFromRender(render, {
          workerBaseUrl: EXTERNAL_RENDERER_PROXY_BASE,
          canvasId,
        }),
      )
      liveStore.setExternalRendererTokens(tokens)
      liveStore.setExternalRendererThemeMode(targetTheme)
      liveStore.setExternalRendererConnectionState('connected', null, frameId)

      this.emit({
        status: 'connected',
        message: null,
        frameId,
        canvasId,
        revision: health.revision ?? this.state.revision,
        updatedAtEpochMs: health.updatedAtEpochMs ?? this.state.updatedAtEpochMs,
        lastSuccessAt: Date.now(),
        busy: false,
      })
      this.schedulePoll(gen)
      return true
    } catch (err) {
      if (gen !== this.opGen) return false
      const msg = err instanceof Error ? err.message : 'Failed to connect to external renderer.'
      this.emit({ status: 'error', message: msg, busy: false })
      useStore.getState().setExternalRendererConnectionState('error', msg, this.state.frameId)
      return false
    } finally {
      if (gen === this.opGen) this.inFlight = false
    }
  }

  async pollOnce(): Promise<void> {
    const gen = this.opGen
    const { canvasId, frameId, selectedPreviewId, status } = this.state
    if (status !== 'connected' && status !== 'stale') return
    if (!canvasId || !frameId || !selectedPreviewId) return
    if (this.getActiveCanvasId() !== canvasId) {
      this.disconnect()
      return
    }
    if (this.inFlight) {
      this.pendingPoll = true
      return
    }

    this.inFlight = true
    const controller = new AbortController()
    this.abortController = controller
    const client = this.makeClient(canvasId, controller.signal)

    try {
      const health = await client.health()
      if (gen !== this.opGen || this.getActiveCanvasId() !== canvasId) return
      if (health.lastReloadOk === false) {
        const msg = health.lastReloadError || 'Worker reload failed'
        this.emit({ status: 'stale', message: msg })
        useStore.getState().setExternalRendererConnectionState('stale', msg, frameId)
        this.schedulePoll(gen)
        return
      }
      const nextRev = health.revision ?? null
      const nextEpoch = health.updatedAtEpochMs ?? null
      const changed = nextRev !== this.state.revision || nextEpoch !== this.state.updatedAtEpochMs || status === 'stale'
      if (!changed) {
        this.schedulePoll(gen)
        return
      }

      const storeGenBefore = useStore.getState().externalRendererGeneration
      const activeTheme = useStore.getState().externalRendererThemeMode()
      const rendered = await client.render({
        schemaVersion: RENDERER_SCHEMA_VERSION,
        previewId: selectedPreviewId,
        themeMode: activeTheme,
        changedFiles: [],
      })
      if (gen !== this.opGen || this.getActiveCanvasId() !== canvasId) {
        return
      }
      if (useStore.getState().externalRendererGeneration !== storeGenBefore) {
        this.schedulePoll(gen)
        return
      }
      if (!hasCompleteFileDigests(rendered)) {
        const msg = 'Refresh response is missing per-file SHA-256 digests.'
        this.emit({ status: 'stale', message: msg })
        useStore.getState().setExternalRendererConnectionState('stale', msg, frameId)
        this.schedulePoll(gen)
        return
      }

      const store = useStore.getState()
      store.patchExternalRendererFrame(frameId, {
        themeMode: rendered.themeMode,
        commitSha: rendered.commitSha,
        dirtyTree: rendered.dirtyTree,
        imageWidthPx: rendered.imageWidthPx,
        imageHeightPx: rendered.imageHeightPx,
        renderPngBase64: rendered.renderPngBase64,
        sourceRefs: rendered.sourceRefs,
        fileSha256ByPath: rendered.fileSha256ByPath ?? {},
        telemetry: rendered.telemetry,
      })
      store.setExternalRendererConnectionState('connected', null, frameId)
      this.emit({
        status: 'connected',
        message: null,
        themeMode: rendered.themeMode,
        revision: nextRev,
        updatedAtEpochMs: nextEpoch,
        lastSuccessAt: Date.now(),
      })
      this.schedulePoll(gen)
    } catch (err) {
      if (gen !== this.opGen) return
      const msg = err instanceof Error ? err.message : 'External renderer poll failed'
      if (
        err instanceof RendererBridgeError &&
        (err.httpStatus === 401 || err.httpStatus === 403 || err.httpStatus === 404)
      ) {
        this.emit({ status: 'error', message: msg })
        useStore.getState().setExternalRendererConnectionState('error', msg, frameId)
        return
      }
      this.emit({ status: 'stale', message: msg })
      useStore.getState().setExternalRendererConnectionState('stale', msg, frameId)
      this.schedulePoll(gen)
    } finally {
      if (gen === this.opGen) {
        this.inFlight = false
        if (this.pendingPoll) {
          this.pendingPoll = false
          queueMicrotask(() => {
            if (gen === this.opGen) void this.pollOnce()
          })
        }
      }
    }
  }

  disconnect() {
    this.opGen += 1
    this.clearPollTimer()
    this.abortController?.abort()
    this.abortController = null
    this.inFlight = false
    this.pendingPoll = false
    const frameId = this.state.frameId
    const store = useStore.getState()
    if (frameId) {
      store.setExternalRendererFrame(frameId, null)
    }
    store.setExternalRendererTokens(null)
    store.setExternalRendererConnectionState('idle', null, null)
    store.bumpExternalRendererGeneration()
    this.emit({
      status: 'idle',
      message: null,
      frameId: null,
      revision: null,
      updatedAtEpochMs: null,
      busy: false,
    })
  }
}
