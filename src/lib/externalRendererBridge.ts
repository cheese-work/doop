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

  constructor(code: ExternalRendererBridgeErrorCode, message: string, httpStatus?: number) {
    super(message)
    this.name = 'ExternalRendererBridgeError'
    this.code = code
    this.httpStatus = httpStatus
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
 * Resolve a rendered PNG hit from display coordinates using exact floor scaling
 * (`[left, right)` x `[top, bottom)`). Deepest (last) matching `SourceRef` wins;
 * out-of-range coordinates or non-positive dimensions return `null`.
 */
export function resolveSourceAtDisplayPoint(
  displayX: number,
  displayY: number,
  displayWidth: number,
  displayHeight: number,
  sourceRefs: readonly SourceRef[],
  imageWidthPx: number,
  imageHeightPx: number,
): SourceRef | null {
  if (
    !Number.isFinite(displayX) ||
    !Number.isFinite(displayY) ||
    !Number.isFinite(displayWidth) ||
    !Number.isFinite(displayHeight) ||
    !Number.isFinite(imageWidthPx) ||
    !Number.isFinite(imageHeightPx)
  ) {
    return null
  }
  if (displayWidth <= 0 || displayHeight <= 0 || imageWidthPx <= 0 || imageHeightPx <= 0) {
    return null
  }
  if (displayX < 0 || displayX >= displayWidth || displayY < 0 || displayY >= displayHeight) {
    return null
  }
  const imageBox = externalRendererImageBox(imageWidthPx, imageHeightPx, displayWidth, displayHeight)
  const localX = displayX - imageBox.x
  const localY = displayY - imageBox.y
  if (localX < 0 || localX >= imageBox.width || localY < 0 || localY >= imageBox.height) {
    return null
  }
  const imageX = Math.floor((localX * imageWidthPx) / imageBox.width)
  const imageY = Math.floor((localY * imageHeightPx) / imageBox.height)
  for (let i = sourceRefs.length - 1; i >= 0; i--) {
    const ref = sourceRefs[i]
    if (!ref) continue
    const { left, top, right, bottom } = ref.boundsPx
    if (left <= imageX && imageX < right && top <= imageY && imageY < bottom) {
      return ref
    }
  }
  return null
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
  /** Called after a proof response arrives; throws when the response no longer belongs to the active scope. */
  assertScopeActive?: () => void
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
  const canvasChangedError = (message: string) => new ExternalRendererBridgeError('HTTP_ERROR', message)
  const isCanvasActive = () => {
    if (!options.getActiveCanvasId) return true
    const active = options.getActiveCanvasId()
    return Boolean(active) && active === canvasId
  }
  const scopedFetch: typeof fetch = (input, init) => {
    if (!isCanvasActive()) {
      return Promise.reject(canvasChangedError('Active canvas changed; cancelled external renderer request.'))
    }
    const headers = new Headers(init?.headers)
    headers.set('X-Canvas-Id', canvasId)
    return baseFetch(input, { ...init, headers })
  }
  return createExternalRendererBridgeClient({
    baseUrl: options.baseUrl ?? EXTERNAL_RENDERER_PROXY_BASE,
    fetchImpl: scopedFetch,
    timeoutMs: options.timeoutMs,
    assertScopeActive: () => {
      if (!isCanvasActive()) {
        throw canvasChangedError('Active canvas changed during the request; discarded external renderer response.')
      }
    },
  })
}

/** Same escaping as the worker's canonical payload: only backslash and double quote. */
function escapeCanonicalJson(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** Canonical manifest payload (fixed key order, `manifestSha256` excluded) that the worker hashes. */
function canonicalManifestPayload(manifest: ProofManifest): string {
  const frames = manifest.frames
    .map(
      (f) =>
        `{"previewId":"${escapeCanonicalJson(f.previewId)}","themeMode":"${escapeCanonicalJson(f.themeMode)}",` +
        `"pngSha256":"${f.pngSha256}","imageWidthPx":${f.imageWidthPx},"imageHeightPx":${f.imageHeightPx},` +
        `"sourceRefsCount":${f.sourceRefsCount}}`,
    )
    .join(',')
  return (
    `{"schemaVersion":"${escapeCanonicalJson(manifest.schemaVersion)}","baseSha":"${manifest.baseSha}",` +
    `"prHeadSha":"${manifest.prHeadSha}","dirtyTree":${manifest.dirtyTree},"frames":[${frames}]}`
  )
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

function rejectManifest(reason: string): never {
  throw new ExternalRendererBridgeError('INVALID_SCHEMA', `POST /proof/export manifest rejected: ${reason}`)
}

/** Fail closed unless the manifest matches the request, covers exactly previewIds x themeModes, and hashes right. */
async function assertManifestMatchesRequest(request: ProofExportRequest, manifest: ProofManifest): Promise<void> {
  if (manifest.baseSha !== request.baseSha) rejectManifest('baseSha differs from the request')
  if (manifest.prHeadSha !== request.prHeadSha) rejectManifest('prHeadSha differs from the request')
  if (manifest.frames.length === 0) rejectManifest('frames are empty')

  const keyOf = (previewId: string, themeMode: string) => JSON.stringify([previewId, themeMode])
  const expected = new Set<string>()
  for (const previewId of request.previewIds) {
    for (const themeMode of request.themeModes) expected.add(keyOf(previewId, themeMode))
  }
  const seen = new Set<string>()
  for (const frame of manifest.frames) {
    const key = keyOf(frame.previewId, frame.themeMode)
    if (seen.has(key)) rejectManifest(`duplicate frame ${frame.previewId} (${frame.themeMode})`)
    seen.add(key)
    if (!expected.has(key)) rejectManifest(`unrequested frame ${frame.previewId} (${frame.themeMode})`)
  }
  for (const key of expected) {
    if (!seen.has(key)) {
      const [previewId, themeMode] = JSON.parse(key) as [string, string]
      rejectManifest(`missing frame ${previewId} (${themeMode})`)
    }
  }

  const recomputed = await sha256Hex(canonicalManifestPayload(manifest))
  if (recomputed !== manifest.manifestSha256.toLowerCase()) {
    rejectManifest('manifestSha256 does not match the recomputed canonical hash')
  }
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
      throw new ExternalRendererBridgeError('HTTP_ERROR', `${label} failed with HTTP ${res.status}`, res.status)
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
      await assertManifestMatchesRequest(validated, manifest)
      options.assertScopeActive?.()
      return manifest
    },
  }
}
