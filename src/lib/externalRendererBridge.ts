import type { z } from 'zod'
import { externalRendererImageBox } from './externalRendererUi'
import { rendererTimeoutMs } from '../../shared/rendererTimeouts'
import {
  HealthResponseSchema,
  OverrideRequestSchema,
  OverrideResponseSchema,
  PreviewsResponseSchema,
  ProofExportRequestSchema,
  ProofManifestSchema,
  RenderErrorResponseSchema,
  RenderRequestSchema,
  RenderResponseSchema,
  TokenPayloadSchema,
  type HealthResponse,
  type OverrideRequest,
  type OverrideResponse,
  type PatchOutcome,
  type PreviewsResponse,
  type ProofExportRequest,
  type ProofManifest,
  type RenderErrorResponse,
  type RenderRequest,
  type RenderResponse,
  type SourceRef,
  type TokenPayload,
} from './externalRendererContract.ts'

export type NonEditablePatchOutcome = Exclude<PatchOutcome, 'OWNED'>

export interface NonEditableOverrideBadge {
  editable: false
  patchOutcome: NonEditablePatchOutcome
  status: string
  httpStatus: number
  reason: string
}

export type OverrideResult =
  { ok: true; response: OverrideResponse } | { ok: false; badge: NonEditableOverrideBadge; response: OverrideResponse }

export type ExternalRendererBridgeErrorCode = 'TIMEOUT' | 'NETWORK_ERROR' | 'HTTP_ERROR' | 'INVALID_SCHEMA'

export class ExternalRendererBridgeError extends Error {
  readonly code: ExternalRendererBridgeErrorCode
  readonly httpStatus?: number
  /** Structured diagnostics from a failed render body, when the worker sent them. */
  readonly renderError?: RenderErrorResponse

  constructor(
    code: ExternalRendererBridgeErrorCode,
    message: string,
    httpStatus?: number,
    renderError?: RenderErrorResponse,
  ) {
    super(message)
    this.name = 'ExternalRendererBridgeError'
    this.code = code
    this.httpStatus = httpStatus
    if (renderError) this.renderError = renderError
  }
}

/** /render and /override run the renderer worker, /proof/export runs several renders; the rest answer quickly. Same budgets as the proxy. */
export function requestTimeoutForPath(path: string): number {
  return rendererTimeoutMs(path)
}

const NON_EDITABLE_DEFAULT_REASONS: Record<NonEditablePatchOutcome, string> = {
  SHARED_COMPONENT: 'Component is shared across multiple call sites and is read-only.',
  REPEATED_INSTANCE: 'Repeated loop/list instance is read-only.',
  SHARED_TOKEN: 'Value references a shared theme token and cannot be overridden inline.',
  SHARED_MODIFIER: 'Shared modifier cannot be mutated safely.',
  COMPUTED: 'Computed expression cannot be overridden safely.',
  CONFLICT_SHA_MISMATCH: 'Source file changed on disk; reload before applying overrides.',
}

/**
 * Every rendered ref under a display point (`[left, right)` x `[top, bottom)`),
 * front-most (last in worker order) first. Out-of-range coordinates or
 * non-positive dimensions return `[]`.
 */
export function resolveSourcesAtDisplayPoint(
  displayX: number,
  displayY: number,
  displayWidth: number,
  displayHeight: number,
  sourceRefs: readonly SourceRef[],
  imageWidthPx: number,
  imageHeightPx: number,
): SourceRef[] {
  if (
    !Number.isFinite(displayX) ||
    !Number.isFinite(displayY) ||
    !Number.isFinite(displayWidth) ||
    !Number.isFinite(displayHeight) ||
    !Number.isFinite(imageWidthPx) ||
    !Number.isFinite(imageHeightPx)
  ) {
    return []
  }
  if (displayWidth <= 0 || displayHeight <= 0 || imageWidthPx <= 0 || imageHeightPx <= 0) {
    return []
  }
  if (displayX < 0 || displayX >= displayWidth || displayY < 0 || displayY >= displayHeight) {
    return []
  }
  const imageBox = externalRendererImageBox(imageWidthPx, imageHeightPx, displayWidth, displayHeight)
  const localX = displayX - imageBox.x
  const localY = displayY - imageBox.y
  if (localX < 0 || localX >= imageBox.width || localY < 0 || localY >= imageBox.height) {
    return []
  }
  const imageX = Math.floor((localX * imageWidthPx) / imageBox.width)
  const imageY = Math.floor((localY * imageHeightPx) / imageBox.height)
  const hits: SourceRef[] = []
  for (let i = sourceRefs.length - 1; i >= 0; i--) {
    const ref = sourceRefs[i]
    if (!ref) continue
    const { left, top, right, bottom } = ref.boundsPx
    if (left <= imageX && imageX < right && top <= imageY && imageY < bottom) hits.push(ref)
  }
  return hits
}

/** The deepest (last) ref under a display point, or `null`. */
export function resolveSourceAtDisplayPoint(
  displayX: number,
  displayY: number,
  displayWidth: number,
  displayHeight: number,
  sourceRefs: readonly SourceRef[],
  imageWidthPx: number,
  imageHeightPx: number,
): SourceRef | null {
  return (
    resolveSourcesAtDisplayPoint(
      displayX,
      displayY,
      displayWidth,
      displayHeight,
      sourceRefs,
      imageWidthPx,
      imageHeightPx,
    )[0] ?? null
  )
}

/** Build a structured fail-closed non-editable badge payload for any non-OWNED outcome. */
export function toNonEditableOverrideBadge(
  patchOutcome: NonEditablePatchOutcome,
  status: string,
  httpStatus: number,
  reason?: string | null,
): NonEditableOverrideBadge {
  const trimmed = reason?.trim()
  return {
    editable: false,
    patchOutcome,
    status,
    httpStatus,
    reason: trimmed && trimmed.length > 0 ? trimmed : NON_EDITABLE_DEFAULT_REASONS[patchOutcome],
  }
}

export interface ExternalRendererBridgeClientOptions {
  baseUrl: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export interface ExternalRendererBridgeClient {
  health(): Promise<HealthResponse>
  previews(): Promise<PreviewsResponse>
  render(request: RenderRequest): Promise<RenderResponse>
  applyOverride(request: OverrideRequest): Promise<OverrideResult>
  getTokens(): Promise<TokenPayload>
  exportProof(request: ProofExportRequest): Promise<ProofManifest>
}

export const EXTERNAL_RENDERER_PROXY_BASE = '/api/external-renderer'

export function hasCompleteFileDigests(render: RenderResponse): boolean {
  const digests = render.fileSha256ByPath
  if (!digests) return false
  return render.sourceRefs.every((ref) => {
    const sha = digests[ref.file]
    return typeof sha === 'string' && /^[0-9a-f]{64}$/i.test(sha)
  })
}

export interface ScopedRendererClientOptions {
  baseUrl?: string
  canvasId: string | undefined
  fetchImpl?: typeof fetch
  timeoutMs?: number
  getActiveCanvasId?: () => string | undefined
}

export function createScopedRendererClient(options: ScopedRendererClientOptions): ExternalRendererBridgeClient {
  const canvasId = options.canvasId?.trim()
  if (!canvasId) {
    throw new ExternalRendererBridgeError('HTTP_ERROR', 'External renderer connection is missing canvas scope.')
  }
  const baseFetch = options.fetchImpl ?? globalThis.fetch
  const scopedFetch: typeof fetch = (input, init) => {
    if (options.getActiveCanvasId) {
      const active = options.getActiveCanvasId()
      if (!active || active !== canvasId) {
        return Promise.reject(
          new ExternalRendererBridgeError('HTTP_ERROR', 'Active canvas changed; cancelled external renderer request.'),
        )
      }
    }
    const headers = new Headers(init?.headers)
    headers.set('X-Canvas-Id', canvasId)
    return baseFetch(input, { ...init, headers })
  }
  return createExternalRendererBridgeClient({
    baseUrl: options.baseUrl ?? EXTERNAL_RENDERER_PROXY_BASE,
    fetchImpl: scopedFetch,
    timeoutMs: options.timeoutMs,
  })
}

function parseSchema<T>(
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: z.ZodError } },
  payload: unknown,
  label: string,
): T {
  const parsed = schema.safeParse(payload)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    const detail = first ? `${first.path.join('.') || '<root>'}: ${first.message}` : 'schema validation failed'
    throw new ExternalRendererBridgeError('INVALID_SCHEMA', `${label} failed schema validation: ${detail}`)
  }
  return parsed.data
}

async function readJsonResponse(res: Response, label: string): Promise<unknown> {
  try {
    return await res.json()
  } catch {
    throw new ExternalRendererBridgeError(
      'INVALID_SCHEMA',
      `${label} returned non-JSON response (${res.status})`,
      res.status,
    )
  }
}

export function createExternalRendererBridgeClient(
  options: ExternalRendererBridgeClientOptions,
): ExternalRendererBridgeClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, '')
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  async function requestRaw(path: string, init: RequestInit, label: string): Promise<Response> {
    const controller = new AbortController()
    const pathTimeoutMs = options.timeoutMs ?? requestTimeoutForPath(path)
    const timer = setTimeout(() => controller.abort(), pathTimeoutMs)
    try {
      return await fetchFn(`${baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          ...(init.body !== undefined ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
          ...init.headers,
        },
      })
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new ExternalRendererBridgeError('TIMEOUT', `${label} timed out after ${pathTimeoutMs}ms`)
      }
      if (err instanceof Error && err.name === 'AbortError') {
        throw new ExternalRendererBridgeError('TIMEOUT', `${label} timed out after ${pathTimeoutMs}ms`)
      }
      throw new ExternalRendererBridgeError(
        'NETWORK_ERROR',
        `${label} network error: ${err instanceof Error ? err.message : String(err)}`,
      )
    } finally {
      clearTimeout(timer)
    }
  }

  async function requestJson<T>(path: string, init: RequestInit, schema: z.ZodType<T>, label: string): Promise<T> {
    const res = await requestRaw(path, init, label)
    if (!res.ok) {
      const body = await res.json().catch(() => null)
      const detail = RenderErrorResponseSchema.safeParse(body)
      throw new ExternalRendererBridgeError(
        'HTTP_ERROR',
        `${label} failed with HTTP ${res.status}`,
        res.status,
        detail.success ? detail.data : undefined,
      )
    }
    const json = await readJsonResponse(res, label)
    return parseSchema(schema, json, label)
  }

  return {
    health() {
      return requestJson('/health', { method: 'GET' }, HealthResponseSchema, 'GET /health')
    },

    previews() {
      return requestJson('/previews', { method: 'GET' }, PreviewsResponseSchema, 'GET /previews')
    },

    render(request) {
      const validated = parseSchema(RenderRequestSchema, request, 'RenderRequest')
      return requestJson(
        '/render',
        { method: 'POST', body: JSON.stringify(validated) },
        RenderResponseSchema,
        'POST /render',
      )
    },

    async applyOverride(request) {
      const validated = parseSchema(OverrideRequestSchema, request, 'OverrideRequest')
      const res = await requestRaw('/override', { method: 'POST', body: JSON.stringify(validated) }, 'POST /override')
      if (!res.ok && res.status !== 409 && res.status !== 422) {
        throw new ExternalRendererBridgeError('HTTP_ERROR', `POST /override failed with HTTP ${res.status}`, res.status)
      }
      const json = await readJsonResponse(res, 'POST /override')
      const parsed = parseSchema(OverrideResponseSchema, json, 'OverrideResponse')
      if (res.ok && parsed.status === 'APPLIED' && parsed.patchOutcome === 'OWNED') {
        return { ok: true, response: parsed }
      }
      const outcome: NonEditablePatchOutcome =
        parsed.patchOutcome === 'OWNED' ? 'CONFLICT_SHA_MISMATCH' : parsed.patchOutcome
      return {
        ok: false,
        badge: toNonEditableOverrideBadge(outcome, parsed.status, res.status, parsed.reason),
        response: parsed,
      }
    },

    getTokens() {
      return requestJson('/tokens', { method: 'GET' }, TokenPayloadSchema, 'GET /tokens')
    },

    async exportProof(request) {
      const validated = parseSchema(ProofExportRequestSchema, request, 'ProofExportRequest')
      const manifest = await requestJson(
        '/proof/export',
        { method: 'POST', body: JSON.stringify(validated) },
        ProofManifestSchema,
        'POST /proof/export',
      )
      if (manifest.dirtyTree) {
        throw new ExternalRendererBridgeError('HTTP_ERROR', 'POST /proof/export refused dirty working tree', 409)
      }
      return manifest
    },
  }
}
