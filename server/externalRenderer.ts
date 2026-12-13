import dns from 'node:dns/promises'
import net from 'node:net'
import type { LookupFunction } from 'node:net'
import express from 'express'
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici'
import { canAccessCanvas, canEditCanvas } from './access.ts'
import { env } from './env.ts'
import { store } from './store.ts'
import { rendererTimeoutMs } from '../shared/rendererTimeouts.ts'

export const EXTERNAL_RENDERER_MAX_REQUEST_BYTES = 1024 * 1024
export const EXTERNAL_RENDERER_MAX_RESPONSE_BYTES = 32 * 1024 * 1024
export const EXTERNAL_RENDERER_TIMEOUT_MS = 10_000
export const EXTERNAL_RENDERER_RENDER_TIMEOUT_MS = 30_000

const ALLOWED_GET_PATHS = new Set(['/health', '/previews', '/tokens'])
const ALLOWED_POST_PATHS = new Set(['/render', '/override'])

type ForwardSubpath = '/health' | '/previews' | '/tokens' | '/render' | '/override' | '/proof/export'

/** Proof export is validated per route (`validateProofExportBody`) and has its own path segment pair. */
const PROOF_EXPORT_PATH = '/proof/export'
/** Frames are previewIds x themeModes; one request may ask for at most this many. */
export const PROOF_EXPORT_MAX_FRAMES = 16
const GIT_SHA_RE = /^[0-9a-f]{40}$/

export interface RendererAddress {
  address: string
  family: 4 | 6
}

export type RendererLookup = (hostname: string) => Promise<RendererAddress[]>

export interface ValidatedRendererOrigin {
  origin: string
  hostname: string
  protocol: 'http:' | 'https:'
  port: string
}

export interface AllowedRendererHost {
  hostname: string
  port?: string
}

export class ExternalRendererError extends Error {
  readonly statusCode: number

  constructor(message: string, statusCode: number) {
    super(message)
    this.name = 'ExternalRendererError'
    this.statusCode = statusCode
  }
}

const blockedIpv4 = new net.BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['169.254.0.0', 16],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blockedIpv4.addSubnet(network, prefix, 'ipv4')
}

const blockedIpv6 = new net.BlockList()
for (const [network, prefix] of [
  ['::', 128],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  blockedIpv6.addSubnet(network, prefix, 'ipv6')
}

function unwrapIpv4Mapped(ip: string): string | null {
  const lower = ip.toLowerCase()
  const dotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(lower)
  if (dotted?.[1] && net.isIPv4(dotted[1])) return dotted[1]
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower)
  if (!hex?.[1] || !hex[2]) return null
  const hi = Number.parseInt(hex[1], 16)
  const lo = Number.parseInt(hex[2], 16)
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
}

/** Reject link-local/cloud metadata, unspecified, group-cast, and IPv4-mapped equivalents. */
export function isBlockedRendererIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '')
  const family = net.isIP(ip)
  if (family === 0) return true
  if (family === 4) return blockedIpv4.check(ip, 'ipv4')
  const mapped = unwrapIpv4Mapped(ip)
  if (mapped) return blockedIpv4.check(mapped, 'ipv4')
  return blockedIpv6.check(ip, 'ipv6')
}

export function parseAllowedRendererHost(rawEntry: string): AllowedRendererHost | null {
  const entry = rawEntry.trim().toLowerCase()
  if (!entry || entry.includes('*') || entry.includes('/') || entry.includes('@') || entry.startsWith('.')) {
    return null
  }
  if (entry.startsWith('[')) {
    const bracketEnd = entry.indexOf(']')
    if (bracketEnd <= 1) return null
    const host = entry.slice(1, bracketEnd).replace(/\.$/, '')
    if (net.isIPv6(host) === false) return null
    const rest = entry.slice(bracketEnd + 1)
    if (!rest) return { hostname: host }
    if (!/^:\d+$/.test(rest)) return null
    const port = rest.slice(1)
    const portNum = Number(port)
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null
    return { hostname: host, port }
  }
  if (net.isIPv6(entry)) {
    return { hostname: entry }
  }
  const colonIdx = entry.lastIndexOf(':')
  if (colonIdx !== -1) {
    const host = entry.slice(0, colonIdx).replace(/\.$/, '')
    const port = entry.slice(colonIdx + 1)
    const portNum = Number(port)
    if (!host || !/^\d+$/.test(port) || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return null
    }
    return { hostname: host, port }
  }
  return { hostname: entry.replace(/\.$/, '') }
}

export function validateRendererOrigin(rawOrigin: string, allowedHosts: readonly string[]): ValidatedRendererOrigin {
  let url: URL
  try {
    url = new URL(rawOrigin.trim())
  } catch {
    throw new ExternalRendererError('External renderer origin is invalid', 502)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ExternalRendererError('External renderer protocol is invalid', 502)
  }
  if (url.username || url.password) {
    throw new ExternalRendererError('External renderer origin must not contain credentials', 502)
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new ExternalRendererError('External renderer origin must not contain path, query, or fragment', 502)
  }
  const hostname = url.hostname
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^\[|\]$/g, '')
  if (!hostname) {
    throw new ExternalRendererError('External renderer hostname is invalid', 502)
  }
  const port = url.port || (url.protocol === 'https:' ? '443' : '80')
  const matched = allowedHosts.some((raw) => {
    const allowed = parseAllowedRendererHost(raw)
    if (!allowed) return false
    if (allowed.hostname !== hostname) return false
    return allowed.port === undefined || allowed.port === port
  })
  if (!matched) {
    throw new ExternalRendererError('External renderer host is not in allowlist', 502)
  }
  if (net.isIP(hostname) !== 0 && isBlockedRendererIp(hostname)) {
    throw new ExternalRendererError('External renderer IP is blocked', 502)
  }
  return {
    origin: url.origin,
    hostname,
    protocol: url.protocol,
    port,
  }
}

function createPinnedRendererLookup(expectedHost: string, addresses: RendererAddress[]): LookupFunction {
  if (!addresses.length || addresses.some((a) => isBlockedRendererIp(a.address))) {
    throw new ExternalRendererError('External renderer resolved to a blocked address', 502)
  }
  const normalizedExpected = expectedHost.toLowerCase().replace(/\.$/, '')
  return (hostname, options, callback) => {
    const normalized = hostname
      .toLowerCase()
      .replace(/\.$/, '')
      .replace(/^\[|\]$/g, '')
    if (normalized !== normalizedExpected) {
      callback(Object.assign(new Error('unexpected hostname during pinned lookup'), { code: 'ENOTFOUND' }), '', 0)
      return
    }
    const family = typeof options === 'number' ? options : options.family
    const candidates = family === 4 || family === 6 ? addresses.filter((a) => a.family === family) : addresses
    const first = candidates[0]
    if (!first) {
      callback(Object.assign(new Error('no approved address for requested family'), { code: 'ENOTFOUND' }), '', 0)
      return
    }
    if (typeof options === 'object' && options.all) callback(null, candidates)
    else callback(null, first.address, first.family)
  }
}

async function readResponseBounded(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0)
  const declared = Number(response.headers.get('content-length') || 0)
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body.cancel().catch(() => {})
    throw new ExternalRendererError('External renderer response exceeded size cap', 502)
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new ExternalRendererError('External renderer response exceeded size cap', 502)
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks)
  } catch (err) {
    await reader.cancel().catch(() => {})
    throw err
  }
}

export async function forwardExternalRendererRequest(
  reqSpec: {
    subpath: ForwardSubpath
    method: 'GET' | 'POST'
    body?: unknown
  },
  options: {
    lookup?: RendererLookup
    timeoutMs?: number
    signal?: AbortSignal
  } = {},
): Promise<{ status: number; data: unknown }> {
  const rawOrigin = env.EXTERNAL_RENDERER_URL?.trim()
  if (!rawOrigin) {
    throw new ExternalRendererError('External renderer is not configured', 404)
  }

  const validated = validateRendererOrigin(rawOrigin, env.EXTERNAL_RENDERER_ALLOWED_HOSTS)
  const literalFamily = net.isIP(validated.hostname)
  let addresses: RendererAddress[]
  if (literalFamily !== 0) {
    addresses = [{ address: validated.hostname, family: literalFamily as 4 | 6 }]
  } else {
    const lookupFn =
      options.lookup ??
      (async (host: string) => (await dns.lookup(host, { all: true, verbatim: true })) as RendererAddress[])
    try {
      addresses = await lookupFn(validated.hostname)
    } catch {
      throw new ExternalRendererError('External renderer DNS lookup failed', 502)
    }
  }
  if (!addresses.length || addresses.some((a) => isBlockedRendererIp(a.address))) {
    throw new ExternalRendererError('External renderer resolved to a blocked address', 502)
  }

  const timeoutMs = options.timeoutMs ?? rendererTimeoutMs(reqSpec.subpath)
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  const onExternalAbort = () => controller.abort()
  if (options.signal) {
    if (options.signal.aborted) controller.abort()
    else options.signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  const dispatcher = new Agent({
    connect: { lookup: createPinnedRendererLookup(validated.hostname, addresses) },
    connections: 1,
    pipelining: 0,
  })

  try {
    const targetUrl = `${validated.origin}${reqSpec.subpath}`
    const serializedBody = reqSpec.method === 'POST' ? JSON.stringify(reqSpec.body ?? {}) : undefined
    const init: UndiciRequestInit = {
      method: reqSpec.method,
      headers: {
        Accept: 'application/json',
        ...(serializedBody !== undefined ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
      },
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
      redirect: 'error',
      signal: controller.signal,
      dispatcher,
    }
    const response = (await undiciFetch(targetUrl, init)) as unknown as Response
    const buf = await readResponseBounded(response, EXTERNAL_RENDERER_MAX_RESPONSE_BYTES)
    const text = buf.toString('utf8')
    let parsed: unknown
    try {
      parsed = text ? JSON.parse(text) : {}
    } catch {
      throw new ExternalRendererError('External renderer returned invalid JSON', 502)
    }
    return { status: response.status, data: parsed }
  } catch (err) {
    if (err instanceof ExternalRendererError) throw err
    if (timedOut) throw new ExternalRendererError('External renderer request timed out', 504)
    if (controller.signal.aborted) throw new ExternalRendererError('Request aborted', 499)
    throw new ExternalRendererError('External renderer request failed', 502)
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onExternalAbort)
    await dispatcher.close().catch(() => {})
  }
}

function parseCanvasIdHeader(req: express.Request): string | null {
  const raw = req.headers['x-canvas-id']
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 128 || /\s/.test(trimmed)) return null
  return trimmed
}

function sanitizePostBody(
  subpath: '/render' | '/override',
  rawBody: unknown,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { ok: false, error: 'request body must be a JSON object' }
  }
  const obj = rawBody as Record<string, unknown>
  if (typeof obj.schemaVersion !== 'string' || !obj.schemaVersion.trim()) {
    return { ok: false, error: 'schemaVersion is required' }
  }
  if (subpath === '/render') {
    if (typeof obj.previewId !== 'string' || !obj.previewId.trim()) {
      return { ok: false, error: 'previewId is required' }
    }
    if (obj.themeMode !== 'light' && obj.themeMode !== 'dark') {
      return { ok: false, error: 'themeMode must be light or dark' }
    }
    if (!Array.isArray(obj.changedFiles) || !obj.changedFiles.every((f) => typeof f === 'string')) {
      return { ok: false, error: 'changedFiles must be an array of strings' }
    }
    return {
      ok: true,
      value: {
        schemaVersion: obj.schemaVersion,
        previewId: obj.previewId,
        themeMode: obj.themeMode,
        changedFiles: obj.changedFiles,
      },
    }
  }
  const requiredStrings = ['nodeId', 'file', 'property', 'value', 'expectedSha256'] as const
  for (const key of requiredStrings) {
    if (typeof obj[key] !== 'string' || !(obj[key] as string).trim()) {
      return { ok: false, error: `${key} is required` }
    }
  }
  return {
    ok: true,
    value: {
      schemaVersion: obj.schemaVersion,
      nodeId: obj.nodeId,
      file: obj.file,
      property: obj.property,
      value: obj.value,
      expectedSha256: obj.expectedSha256,
    },
  }
}

/** Validates and copies only the known fields of a `/proof/export` body; unknown fields never reach the worker. */
export function validateProofExportBody(
  rawBody: unknown,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { ok: false, error: 'request body must be a JSON object' }
  }
  const obj = rawBody as Record<string, unknown>
  if (typeof obj.schemaVersion !== 'string' || !obj.schemaVersion.trim()) {
    return { ok: false, error: 'schemaVersion is required' }
  }
  for (const key of ['baseSha', 'prHeadSha'] as const) {
    const value = obj[key]
    if (typeof value !== 'string' || !GIT_SHA_RE.test(value)) {
      return { ok: false, error: `${key} must be a 40-character lowercase hex SHA` }
    }
  }
  const { previewIds, themeModes } = obj
  if (!Array.isArray(previewIds) || previewIds.length === 0) {
    return { ok: false, error: 'previewIds must be a non-empty array' }
  }
  if (!previewIds.every((id): id is string => typeof id === 'string' && id.trim() !== '')) {
    return { ok: false, error: 'previewIds must be non-empty strings' }
  }
  if (new Set(previewIds).size !== previewIds.length) {
    return { ok: false, error: 'previewIds must be unique' }
  }
  if (!Array.isArray(themeModes) || themeModes.length === 0) {
    return { ok: false, error: 'themeModes must be a non-empty array' }
  }
  if (!themeModes.every((mode) => mode === 'light' || mode === 'dark')) {
    return { ok: false, error: 'themeModes must be light or dark' }
  }
  if (new Set(themeModes).size !== themeModes.length) {
    return { ok: false, error: 'themeModes must be unique' }
  }
  if (previewIds.length * themeModes.length > PROOF_EXPORT_MAX_FRAMES) {
    return { ok: false, error: `at most ${PROOF_EXPORT_MAX_FRAMES} frames per request` }
  }
  return {
    ok: true,
    value: {
      schemaVersion: obj.schemaVersion,
      baseSha: obj.baseSha,
      prHeadSha: obj.prHeadSha,
      previewIds,
      themeModes,
    },
  }
}

export function createExternalRendererRouter(): express.Router {
  const router = express.Router()

  router.use((req, res, next) => {
    const contentLength = Number(req.headers['content-length'] || 0)
    if (Number.isFinite(contentLength) && contentLength > EXTERNAL_RENDERER_MAX_REQUEST_BYTES) {
      return res.status(413).json({ error: 'request body too large' })
    }
    if (req.method === 'POST' && req.body !== undefined) {
      const byteLen = Buffer.byteLength(JSON.stringify(req.body), 'utf8')
      if (byteLen > EXTERNAL_RENDERER_MAX_REQUEST_BYTES) {
        return res.status(413).json({ error: 'request body too large' })
      }
    }
    next()
  })

  /** Shared by every route: canvas header, canvas lookup and the read/edit gate. Sends the error itself. */
  async function authorizeCanvas(
    req: express.Request,
    res: express.Response,
    access: 'read' | 'edit',
  ): Promise<boolean> {
    const canvasId = parseCanvasIdHeader(req)
    if (!canvasId) {
      res.status(400).json({ error: 'X-Canvas-Id header is required' })
      return false
    }

    await store.load(canvasId)
    res.once('close', store.hold(canvasId))

    const canvas = store.getCanvas(canvasId)
    if (!canvas) {
      res.status(404).json({ error: 'canvas not found' })
      return false
    }

    const userId = req.user?.id
    const allowed = access === 'read' ? canAccessCanvas(userId, canvas) : canEditCanvas(userId, canvas)
    if (!allowed) {
      res.status(403).json({
        error:
          access === 'read'
            ? 'this canvas is private — ask the owner for access'
            : 'you can view this canvas but not edit it — ask the owner for edit access',
      })
      return false
    }
    return true
  }

  async function forwardToWorker(
    req: express.Request,
    res: express.Response,
    spec: { subpath: ForwardSubpath; method: 'GET' | 'POST'; body?: Record<string, unknown> },
  ): Promise<void> {
    const abortController = new AbortController()
    const onClientClose = () => {
      if (!res.writableFinished) abortController.abort()
    }
    res.on('close', onClientClose)

    try {
      const upstream = await forwardExternalRendererRequest(
        {
          subpath: spec.subpath,
          method: spec.method,
          ...(spec.body !== undefined ? { body: spec.body } : {}),
        },
        { signal: abortController.signal },
      )
      if (!res.writableEnded) {
        res.status(upstream.status).json(upstream.data)
      }
    } catch (err) {
      if (res.writableEnded || abortController.signal.aborted) return
      if (err instanceof ExternalRendererError) {
        res.status(err.statusCode).json({ error: err.message })
        return
      }
      res.status(502).json({ error: 'External renderer request failed' })
    } finally {
      res.off('close', onClientClose)
    }
  }

  /* Two path segments never match `/:subpath`, so the proof export route is explicit. */
  router.post(PROOF_EXPORT_PATH, async (req, res) => {
    if (!env.EXTERNAL_RENDERER_URL?.trim()) {
      return res.status(404).json({ error: 'external renderer is not configured' })
    }
    if (!(await authorizeCanvas(req, res, 'edit'))) return
    const checked = validateProofExportBody(req.body)
    if (!checked.ok) {
      return res.status(422).json({ error: checked.error })
    }
    await forwardToWorker(req, res, { subpath: PROOF_EXPORT_PATH, method: 'POST', body: checked.value })
  })

  router.all(PROOF_EXPORT_PATH, (_req, res) => {
    res.status(405).json({ error: 'method not allowed' })
  })

  router.all('/:subpath', async (req, res) => {
    if (!env.EXTERNAL_RENDERER_URL?.trim()) {
      return res.status(404).json({ error: 'external renderer is not configured' })
    }

    const subpath = `/${req.params.subpath}`
    const isGet = req.method === 'GET' && ALLOWED_GET_PATHS.has(subpath)
    const isPost = req.method === 'POST' && ALLOWED_POST_PATHS.has(subpath)
    if (!isGet && !isPost) {
      if (ALLOWED_GET_PATHS.has(subpath) || ALLOWED_POST_PATHS.has(subpath)) {
        return res.status(405).json({ error: 'method not allowed' })
      }
      return res.status(404).json({ error: 'not found' })
    }

    if (!(await authorizeCanvas(req, res, isGet ? 'read' : 'edit'))) return

    let sanitizedBody: Record<string, unknown> | undefined
    if (isPost) {
      const checked = sanitizePostBody(subpath as '/render' | '/override', req.body)
      if (!checked.ok) {
        return res.status(400).json({ error: checked.error })
      }
      sanitizedBody = checked.value
    }

    await forwardToWorker(req, res, {
      subpath: subpath as ForwardSubpath,
      method: isGet ? 'GET' : 'POST',
      ...(sanitizedBody !== undefined ? { body: sanitizedBody } : {}),
    })
  })

  router.use((_req, res) => {
    res.status(404).json({ error: 'not found' })
  })

  return router
}
