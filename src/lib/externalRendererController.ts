import type { Frame } from '../../shared/types'
import {
  EXTERNAL_RENDERER_PROXY_BASE,
  RENDERER_SCHEMA_VERSION,
  RendererBridgeError,
  api,
  createScopedRendererClient,
  hasCompleteFileDigests,
  rendererFrameStateFromRender,
  type HealthResponse,
  type PreviewCatalogEntry,
  type ScopedRendererClient,
  type ThemeMode,
} from './api'
import type { ExternalRendererSchemaVersion } from './externalRendererContract'
import { externalRendererFrameSize } from './externalRendererUi'
import { renderPreviewsSequentially } from './rendererSyncSequence'
import { frameCenterPosition, stageViewportSize } from './framePlacement'
import {
  diagnosticsEntryFromError,
  diagnosticsEntryFromHealth,
  diagnosticsEntryFromRender,
} from './rendererDiagnostics'
import { useStore, type ExternalRendererStatus } from './store'

export const EXTERNAL_RENDERER_POLL_MS = 2500
const SYNC_ALL_GRID_COLS = 3
const SYNC_ALL_GRID_GAP = 40

export interface ExternalRendererSnapshot {
  status: ExternalRendererStatus
  message: string | null
  previews: PreviewCatalogEntry[]
  selectedPreviewId: string
  themeMode: ThemeMode
  frameId: string | null
  frameIds: string[]
  syncedPreviewIds: string[]
  canvasId: string | null
  revision: number | null
  updatedAtEpochMs: number | null
  lastSuccessAt: number | null
  busy: boolean
}

export interface ExternalRendererControllerOptions {
  fetchImpl?: typeof fetch
  createFrame?: (canvasId: string, input: Partial<Frame> & { name: string }) => Promise<Frame>
  updateFrame?: (frameId: string, patch: Partial<Frame>) => Promise<Frame>
  getActiveCanvasId?: () => string | undefined
  pollIntervalMs?: number
}

export class ExternalRendererController {
  private readonly fetchImpl: typeof fetch
  private readonly createFrame: (canvasId: string, input: Partial<Frame> & { name: string }) => Promise<Frame>
  private readonly updateFrame: (frameId: string, patch: Partial<Frame>) => Promise<Frame>
  private readonly getActiveCanvasId: () => string | undefined
  private readonly pollIntervalMs: number
  private readonly listeners = new Set<() => void>()

  private opGen = 0
  private inFlight = false
  private pendingPoll = false
  private pollTimer: ReturnType<typeof setTimeout> | null = null
  private abortController: AbortController | null = null
  private frameIdsByPreviewId = new Map<string, string>()
  private lastRecordedReloadKey: string | null = null
  private workerSchemaVersion: ExternalRendererSchemaVersion | null = null

  private state: ExternalRendererSnapshot = {
    status: 'idle',
    message: null,
    previews: [],
    selectedPreviewId: '',
    themeMode: 'light',
    frameId: null,
    frameIds: [],
    syncedPreviewIds: [],
    canvasId: null,
    revision: null,
    updatedAtEpochMs: null,
    lastSuccessAt: null,
    busy: false,
  }

  constructor(options: ExternalRendererControllerOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
    this.createFrame = options.createFrame ?? api.createFrame
    this.updateFrame = options.updateFrame ?? api.updateFrame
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

  private syncFrameSize(frameId: string, imageWidthPx: number, imageHeightPx: number) {
    const nextSize = externalRendererFrameSize(imageWidthPx, imageHeightPx)
    const liveFrame = useStore.getState().canvas?.frames.find((f) => f.id === frameId)
    if (liveFrame && (liveFrame.width !== nextSize.width || liveFrame.height !== nextSize.height)) {
      useStore.getState().patchFrameLocal(frameId, nextSize)
      void this.updateFrame(frameId, nextSize).catch(() => {})
    }
  }

  private activeSyncTargets(): Array<{ previewId: string; frameId: string }> {
    const targets: Array<{ previewId: string; frameId: string }> = []
    for (const [previewId, frameId] of this.frameIdsByPreviewId.entries()) {
      targets.push({ previewId, frameId })
    }
    if (targets.length === 0 && this.state.frameId && this.state.selectedPreviewId) {
      targets.push({ previewId: this.state.selectedPreviewId, frameId: this.state.frameId })
    }
    return targets
  }

  setSelectedPreviewId(previewId: string) {
    this.emit({ selectedPreviewId: previewId })
  }

  setThemeMode(themeMode: ThemeMode) {
    this.emit({ themeMode })
  }

  async loadCatalog(canvasId: string): Promise<void> {
    if (!canvasId || this.getActiveCanvasId() !== canvasId) return
    const hadFrame =
      this.activeSyncTargets().length > 0 && this.state.canvasId === canvasId && this.state.status === 'connected'
    this.emit({
      canvasId,
      busy: true,
      ...(!hadFrame ? { status: 'loading_catalog', message: null } : {}),
    })
    const client = this.makeClient(canvasId)
    try {
      const [health, catalog] = await Promise.all([client.health(), client.previews()])
      if (this.getActiveCanvasId() !== canvasId) return
      this.recordReloadFailure(health)
      this.workerSchemaVersion = health.schemaVersion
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
      const preloadedHealth = this.workerSchemaVersion ? null : await client.health()
      if (preloadedHealth) {
        if (gen !== this.opGen || this.getActiveCanvasId() !== canvasId) return false
        this.workerSchemaVersion = preloadedHealth.schemaVersion
      }
      const wireVersion = this.workerSchemaVersion ?? RENDERER_SCHEMA_VERSION
      const [tokens, render, health] = await Promise.all([
        client.getTokens(),
        this.renderRecorded(client, {
          schemaVersion: wireVersion,
          previewId: targetPreviewId,
          themeMode: targetTheme,
          changedFiles: [],
        }),
        preloadedHealth ? Promise.resolve(preloadedHealth) : client.health(),
      ])
      if (gen !== this.opGen || this.getActiveCanvasId() !== canvasId) return false
      this.workerSchemaVersion = health.schemaVersion
      if (!hasCompleteFileDigests(render)) {
        const msg = 'Render response is missing per-file SHA-256 digests required for safe overrides.'
        this.emit({ status: 'error', message: msg, busy: false })
        store.setExternalRendererConnectionState('error', msg, this.state.frameId, this.state.frameIds)
        return false
      }

      const previewMeta = this.state.previews.find((p) => p.previewId === targetPreviewId)
      const canvas = useStore.getState().canvas
      const mappedFrameId =
        this.frameIdsByPreviewId.get(targetPreviewId) ??
        (this.frameIdsByPreviewId.size <= 1 ? this.state.frameId : null)
      const existingFrame =
        mappedFrameId && canvas?.frames.some((f) => f.id === mappedFrameId)
          ? canvas.frames.find((f) => f.id === mappedFrameId)!
          : null

      const nextSize = externalRendererFrameSize(render.imageWidthPx, render.imageHeightPx)
      let frameId = existingFrame?.id ?? null
      if (!frameId) {
        const placement = frameCenterPosition(useStore.getState().viewport, stageViewportSize(), nextSize)
        const created = await this.createFrame(canvasId, {
          name: previewMeta?.displayName ?? targetPreviewId.split('.').at(-1) ?? 'External Preview',
          html: '',
          x: placement.x,
          y: placement.y,
          pageId: useStore.getState().activePageId ?? undefined,
          width: nextSize.width,
          height: nextSize.height,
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
      } else {
        this.syncFrameSize(frameId, render.imageWidthPx, render.imageHeightPx)
      }

      if (useStore.getState().externalRendererGeneration !== storeGen) return false
      for (const [prevId, mappedId] of this.frameIdsByPreviewId.entries()) {
        if (mappedId === frameId && prevId !== targetPreviewId) {
          this.frameIdsByPreviewId.delete(prevId)
        }
      }
      this.frameIdsByPreviewId.set(targetPreviewId, frameId)
      const allFrameIds = [...this.frameIdsByPreviewId.values()]
      const syncedPreviewIds = [...this.frameIdsByPreviewId.keys()]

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
      liveStore.setExternalRendererConnectionState('connected', null, frameId, allFrameIds)

      this.emit({
        status: 'connected',
        message: null,
        frameId,
        frameIds: allFrameIds,
        syncedPreviewIds,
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
      useStore.getState().setExternalRendererConnectionState('error', msg, this.state.frameId, this.state.frameIds)
      return false
    } finally {
      if (gen === this.opGen) this.inFlight = false
    }
  }

  /** Record a failed worker reload once; polls that see the same failure again add nothing. */
  private recordReloadFailure(health: HealthResponse) {
    if (health.lastReloadOk !== false) {
      this.lastRecordedReloadKey = null
      return
    }
    const key = [health.revision, health.updatedAtEpochMs, health.lastTraceId, health.lastReloadError].join('|')
    if (key === this.lastRecordedReloadKey) return
    this.lastRecordedReloadKey = key
    const previewId = this.state.selectedPreviewId || this.state.syncedPreviewIds[0] || ''
    useStore.getState().recordRendererDiagnostics(diagnosticsEntryFromHealth(health, { previewId }))
  }

  /** Render once and record the outcome (timings, traceId, structured errors) for the diagnostics drawer. */
  private async renderRecorded(client: ScopedRendererClient, request: Parameters<ScopedRendererClient['render']>[0]) {
    const meta = { previewId: request.previewId }
    try {
      const render = await client.render(request)
      useStore.getState().recordRendererDiagnostics(diagnosticsEntryFromRender(render, meta))
      return render
    } catch (err) {
      if (err instanceof RendererBridgeError && err.renderError) {
        useStore.getState().recordRendererDiagnostics(diagnosticsEntryFromError(err.renderError, meta))
      }
      throw err
    }
  }

  async syncAll(canvasId: string, themeMode?: ThemeMode): Promise<boolean> {
    if (!canvasId || this.getActiveCanvasId() !== canvasId) return false
    const targetTheme = themeMode ?? this.state.themeMode

    this.opGen += 1
    const gen = this.opGen
    this.clearPollTimer()
    this.abortController?.abort()
    this.abortController = new AbortController()
    this.inFlight = true
    this.pendingPoll = false
    this.emit({
      canvasId,
      themeMode: targetTheme,
      status: 'connecting',
      message: null,
      busy: true,
    })

    const client = this.makeClient(canvasId, this.abortController.signal)
    const store = useStore.getState()
    const storeGen = store.bumpExternalRendererGeneration()

    try {
      const [tokens, health, catalog] = await Promise.all([client.getTokens(), client.health(), client.previews()])
      if (gen !== this.opGen || this.getActiveCanvasId() !== canvasId) return false
      const wireVersion = health.schemaVersion
      this.workerSchemaVersion = wireVersion
      if (catalog.previews.length === 0) {
        const msg = 'No previews available from external renderer.'
        this.emit({ previews: [], status: 'error', message: msg, busy: false })
        store.setExternalRendererConnectionState('error', msg, this.state.frameId, this.state.frameIds)
        return false
      }

      type SyncRender = Awaited<ReturnType<typeof client.render>>
      const cols = Math.min(SYNC_ALL_GRID_COLS, catalog.previews.length)
      const rowTops: number[] = []
      const rowNextX: number[] = []
      const rowHeights: number[] = []
      let originX = 0
      let originY = 0
      let newIndex = 0
      const syncedPairs: Array<{ previewId: string; frameId: string; render: SyncRender }> = []

      await renderPreviewsSequentially(
        catalog.previews,
        async (preview) => ({
          preview,
          render: await this.renderRecorded(client, {
            schemaVersion: wireVersion,
            previewId: preview.previewId,
            themeMode: targetTheme,
            changedFiles: [],
          }),
        }),
        (done, total) => {
          if (gen !== this.opGen) return
          this.emit({ status: 'connecting', message: `Syncing ${done}/${total}...`, busy: true })
        },
        // Each frame is placed as soon as its own render lands, so a later failure keeps earlier frames.
        async (_preview, item) => {
          if (gen !== this.opGen || this.getActiveCanvasId() !== canvasId) return false
          if (!hasCompleteFileDigests(item.render)) {
            throw new Error(`Render response for ${item.preview.displayName} is missing per-file SHA-256 digests.`)
          }
          const canvasFrames = useStore.getState().canvas?.frames ?? []
          const mappedId = this.frameIdsByPreviewId.get(item.preview.previewId)
          const existing = mappedId ? canvasFrames.find((f) => f.id === mappedId) : undefined
          if (existing) {
            this.syncFrameSize(existing.id, item.render.imageWidthPx, item.render.imageHeightPx)
            useStore
              .getState()
              .setExternalRendererFrame(
                existing.id,
                rendererFrameStateFromRender(item.render, { workerBaseUrl: EXTERNAL_RENDERER_PROXY_BASE, canvasId }),
              )
            syncedPairs.push({ previewId: item.preview.previewId, frameId: existing.id, render: item.render })
            return true
          }

          const size = externalRendererFrameSize(item.render.imageWidthPx, item.render.imageHeightPx)
          const row = Math.floor(newIndex / cols)
          const col = newIndex % cols
          if (newIndex === 0) {
            // The grid's anchor comes from the first frame's size; later cells cannot move it.
            const centerAnchor = frameCenterPosition(useStore.getState().viewport, stageViewportSize(), size)
            const activePageFrames = canvasFrames.filter(
              (f) => !useStore.getState().activePageId || f.pageId === useStore.getState().activePageId,
            )
            const nonExternalRight = activePageFrames.reduce(
              (maxRight, f) => Math.max(maxRight, f.x + f.width),
              -Infinity,
            )
            const overlapsExisting = activePageFrames.some(
              (f) =>
                centerAnchor.x < f.x + f.width &&
                centerAnchor.x + size.width > f.x &&
                centerAnchor.y < f.y + f.height &&
                centerAnchor.y + size.height > f.y,
            )
            originX =
              overlapsExisting && Number.isFinite(nonExternalRight)
                ? nonExternalRight + SYNC_ALL_GRID_GAP
                : centerAnchor.x
            originY = centerAnchor.y
          }
          if (col === 0) {
            // Rows render in order, so the previous row's height is final when this row starts.
            rowTops[row] =
              row === 0 ? originY : (rowTops[row - 1] ?? 0) + (rowHeights[row - 1] ?? 0) + SYNC_ALL_GRID_GAP
            rowNextX[row] = originX
            rowHeights[row] = 0
          }
          const x = rowNextX[row] ?? originX
          const y = rowTops[row] ?? originY
          const created = await this.createFrame(canvasId, {
            name: item.preview.displayName || item.preview.composable || 'External Preview',
            html: '',
            x: Math.round(x),
            y: Math.round(y),
            pageId: useStore.getState().activePageId ?? undefined,
            width: size.width,
            height: size.height,
          })
          newIndex += 1
          rowHeights[row] = Math.max(rowHeights[row] ?? 0, size.height)
          rowNextX[row] = x + size.width + SYNC_ALL_GRID_GAP
          if (gen !== this.opGen || this.getActiveCanvasId() !== canvasId) return false
          const latestCanvas = useStore.getState().canvas
          if (latestCanvas && latestCanvas.id === canvasId && !latestCanvas.frames.some((f) => f.id === created.id)) {
            useStore.getState().setCanvas({ ...latestCanvas, frames: [...latestCanvas.frames, created] })
          }
          // Record the frame now so it survives a later render failure.
          this.frameIdsByPreviewId.set(item.preview.previewId, created.id)
          useStore
            .getState()
            .setExternalRendererFrame(
              created.id,
              rendererFrameStateFromRender(item.render, { workerBaseUrl: EXTERNAL_RENDERER_PROXY_BASE, canvasId }),
            )
          syncedPairs.push({ previewId: item.preview.previewId, frameId: created.id, render: item.render })
          return true
        },
      )
      if (gen !== this.opGen || this.getActiveCanvasId() !== canvasId) return false

      if (useStore.getState().externalRendererGeneration !== storeGen) return false
      for (const pair of syncedPairs) {
        this.frameIdsByPreviewId.set(pair.previewId, pair.frameId)
      }
      const allFrameIds = [...this.frameIdsByPreviewId.values()]
      const syncedPreviewIds = [...this.frameIdsByPreviewId.keys()]
      const primaryFrameId = allFrameIds[0] ?? null
      const selectedPreviewId = catalog.previews.some((p) => p.previewId === this.state.selectedPreviewId)
        ? this.state.selectedPreviewId
        : (catalog.previews[0]?.previewId ?? '')

      const liveStore = useStore.getState()
      for (const pair of syncedPairs) {
        liveStore.setExternalRendererFrame(
          pair.frameId,
          rendererFrameStateFromRender(pair.render, {
            workerBaseUrl: EXTERNAL_RENDERER_PROXY_BASE,
            canvasId,
          }),
        )
      }
      liveStore.setExternalRendererTokens(tokens)
      liveStore.setExternalRendererThemeMode(targetTheme)
      liveStore.setExternalRendererConnectionState('connected', null, primaryFrameId, allFrameIds)

      this.emit({
        status: 'connected',
        message: null,
        previews: catalog.previews,
        selectedPreviewId,
        frameId: primaryFrameId,
        frameIds: allFrameIds,
        syncedPreviewIds,
        canvasId,
        revision: health.revision ?? catalog.revision,
        updatedAtEpochMs: health.updatedAtEpochMs ?? catalog.updatedAtEpochMs,
        lastSuccessAt: Date.now(),
        busy: false,
      })
      this.schedulePoll(gen)
      return true
    } catch (err) {
      if (gen !== this.opGen) return false
      const msg = err instanceof Error ? err.message : 'Failed to sync all previews from external renderer.'
      this.emit({ status: 'error', message: msg, busy: false })
      useStore.getState().setExternalRendererConnectionState('error', msg, this.state.frameId, this.state.frameIds)
      return false
    } finally {
      if (gen === this.opGen) this.inFlight = false
    }
  }

  async pollOnce(): Promise<void> {
    const gen = this.opGen
    const { canvasId, frameId, frameIds, status } = this.state
    const targets = this.activeSyncTargets()
    if (status !== 'connected' && status !== 'stale') return
    if (!canvasId || targets.length === 0) return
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
      this.recordReloadFailure(health)
      this.workerSchemaVersion = health.schemaVersion
      if (health.lastReloadOk === false) {
        const msg = health.lastReloadError || 'Worker reload failed'
        this.emit({ status: 'stale', message: msg })
        useStore.getState().setExternalRendererConnectionState('stale', msg, frameId, frameIds)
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
      const renderedTargets = await Promise.all(
        targets.map(async (target) => ({
          ...target,
          rendered: await this.renderRecorded(client, {
            schemaVersion: health.schemaVersion,
            previewId: target.previewId,
            themeMode: activeTheme,
            changedFiles: [],
          }),
        })),
      )
      if (gen !== this.opGen || this.getActiveCanvasId() !== canvasId) {
        return
      }
      if (useStore.getState().externalRendererGeneration !== storeGenBefore) {
        this.schedulePoll(gen)
        return
      }
      for (const item of renderedTargets) {
        if (!hasCompleteFileDigests(item.rendered)) {
          const msg = 'Refresh response is missing per-file SHA-256 digests.'
          this.emit({ status: 'stale', message: msg })
          useStore.getState().setExternalRendererConnectionState('stale', msg, frameId, frameIds)
          this.schedulePoll(gen)
          return
        }
      }

      const store = useStore.getState()
      for (const { frameId: targetFrameId, rendered } of renderedTargets) {
        store.patchExternalRendererFrame(targetFrameId, {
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
        this.syncFrameSize(targetFrameId, rendered.imageWidthPx, rendered.imageHeightPx)
      }
      store.setExternalRendererConnectionState('connected', null, frameId, frameIds)
      this.emit({
        status: 'connected',
        message: null,
        themeMode: renderedTargets[0]?.rendered.themeMode ?? activeTheme,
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
        useStore.getState().setExternalRendererConnectionState('error', msg, frameId, frameIds)
        return
      }
      this.emit({ status: 'stale', message: msg })
      useStore.getState().setExternalRendererConnectionState('stale', msg, frameId, frameIds)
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
    this.workerSchemaVersion = null
    const toClear = new Set<string>(this.frameIdsByPreviewId.values())
    for (const id of this.state.frameIds) toClear.add(id)
    if (this.state.frameId) toClear.add(this.state.frameId)
    this.frameIdsByPreviewId.clear()

    const store = useStore.getState()
    for (const id of toClear) {
      store.setExternalRendererFrame(id, null)
    }
    store.setExternalRendererTokens(null)
    store.setExternalRendererConnectionState('idle', null, null, [])
    store.bumpExternalRendererGeneration()
    this.emit({
      status: 'idle',
      message: null,
      frameId: null,
      frameIds: [],
      syncedPreviewIds: [],
      revision: null,
      updatedAtEpochMs: null,
      busy: false,
    })
  }
}
