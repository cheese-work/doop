import { requestView } from './canvasView.ts'
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { request as httpsRequest } from 'node:https'
import express, { type Request, type RequestHandler, type Response } from 'express'
import { placeInHead } from '../shared/htmlSlots.ts'
import { MOUNT_PAGE_PROTOCOL, mountPageBridge } from '../shared/mountPage.ts'
import { env } from './env.ts'
import { isMountHost, mountOriginFor } from './mountPublicOrigin.ts'
import { issueMountTicket, verifyMountTicket } from './mountTicket.ts'
import { isBuildStatusPath, serveBuildStatus } from './mountStatus.ts'

/**
 * /api/mounts/* reverse proxy (CHE-12850): Compose Wasm mounts live on a build host
 * (X99); production Doop (C00) serves them to signed-in users only. Mounted behind the /api
 * session gate in server/index.ts, so nothing here sees an unauthenticated request.
 *
 * - MOUNT_UPSTREAM_URL unset = 404 `mounts not configured` (fail closed, zero upstream calls).
 * - The path is checked before anything is sent: no `.`/`..`/empty segments, backslashes,
 *   control characters, double encoding or `://`. Only the validated path is appended to the
 *   configured origin, so a request can never choose the host.
 *   A path the URL parser would change before sending is refused too.
 * - Bodies stream both ways with node:http, which (unlike fetch) never decodes, so
 *   Content-Encoding, Content-Range and 206 reach the browser byte for byte.
 * - POST /compile-check and /format (those exact paths, not trailing-slash variants) alone carry `Authorization: Bearer MOUNT_COMPILE_TOKEN` when it is set.
 * - `source.json` (and its .br/.gz copies) is never proxied: who may hear a branch or path is decided by the MCP tools.
 * - Headers are allowlisted both ways: the session cookie never leaves Doop, and an upstream
 *   Set-Cookie or Location never reaches the browser.
 *
 * Viewer navigation to a live build receives a short-lived ticket and redirects to the dedicated mount site.
 * The ticket grants read-only access (server/mountTicket.ts) without a viewer session or an upstream credential.
 */

const REQUEST_HEADERS = [
  'accept',
  'accept-encoding',
  'accept-language',
  'content-type',
  'if-match',
  'if-modified-since',
  'if-none-match',
  'if-range',
  'range',
  'user-agent',
]
const RESPONSE_HEADERS = [
  'accept-ranges',
  'cache-control',
  'content-disposition',
  'content-encoding',
  'content-language',
  'content-length',
  'content-range',
  'content-type',
  'etag',
  'expires',
  'last-modified',
  'vary',
]
const MOUNT_PREFIX = '/api/mounts'
const TICKET_PREFIX = '/api/mount-files'
const METHODS = new Set(['GET', 'HEAD', 'POST'])
const READ_METHODS = new Set(['GET', 'HEAD'])
/** POSTs that run a tool on the mount host, which asks for its own token. */
const TOKEN_ROUTES = new Set(['/compile-check', '/format'])

const MOUNT_IMMUTABLE_CACHE = 'public, max-age=31536000, immutable'
/** `engine-3f9a1c2b.wasm`, `index.4e5d6f7a8b.js`, or webpack `658820f72b4617efb380.wasm`: a content-hashed asset. */
const HASHED_ASSET = /^(?:.*[-.][A-Za-z0-9_]{8,}|[0-9a-f]{16,})\.(?:wasm|m?js|css)$/i

function isHashedAsset(target: string): boolean {
  const path = target.split('?')[0] ?? ''
  const last = path.slice(path.lastIndexOf('/') + 1)
  return HASHED_ASSET.test(last)
}

/** A backslash or a control character, which a proxy and an upstream may read differently. */
function unsafe(text: string) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code === 0x5c || code < 0x20 || code === 0x7f) return true
  }
  return false
}

/** The path (and query) to append to the upstream, or null when the request must be refused. */
function upstreamTarget(url: string): string | null {
  const queryAt = url.indexOf('?')
  const path = queryAt === -1 ? url : url.slice(0, queryAt)
  const query = queryAt === -1 ? '' : url.slice(queryAt)
  if (unsafe(url)) return null
  if (path !== '' && !path.startsWith('/')) return null
  let decoded: string
  try {
    decoded = decodeURIComponent(path)
  } catch {
    return null
  }
  if (decoded.includes('%') || unsafe(decoded) || decoded.includes('://')) return null
  const segments = decoded.split('/').slice(1)
  // a trailing slash is a directory request; every other empty segment is `//`
  if (segments.some((segment, i) => segment === '.' || segment === '..' || (segment === '' && i < segments.length - 1)))
    return null
  return path + query
}

function headersFrom(source: IncomingHttpHeaders, allowed: readonly string[]) {
  const out: Record<string, string | string[]> = {}
  for (const name of allowed) {
    const value = source[name]
    if (value !== undefined) out[name] = value
  }
  return out
}

function isCompileCheck(method: string, target: string) {
  const path = target.split('?')[0]
  return method === 'POST' && (path === '/compile-check' || path === '/compile-check/')
}

/** The decoded path the upstream is asked for, or null when parsing the URL made it another one (`#` cuts off the
 *  rest): what is checked and what is served must be one path. */
function servedPath(upstream: URL, base: string, target: string): string | null {
  const root = new URL(base).pathname.replace(/\/$/, '')
  const wanted = root + target.split('?')[0] || '/'
  const served = decodeURIComponent(upstream.pathname)
  return served === decodeURIComponent(wanted) ? served : null
}

/** A mount's `source.json` names its branch and source files: the server reads it upstream, no client gets it. */
function isSourceFile(path: string) {
  return /\/source\.json(\.br|\.gz)?\/*$/i.test(path)
}

/** 90s for a compile check (Gradle stays silent while it works), 30s for everything else. */
function idleTimeout(method: string, target: string) {
  return isCompileCheck(method, target) ? env.MOUNT_COMPILE_TIMEOUT_MS : env.MOUNT_UPSTREAM_TIMEOUT_MS
}

/** Ahead of the session gate, so its refusals carry the header too. */
export const mountSandbox: RequestHandler = (_req, res, next) => {
  res.set('Content-Security-Policy', 'sandbox').set('X-Content-Type-Options', 'nosniff')
  next()
}

/** A browser loading a document. Over plain HTTP it sends no Sec-Fetch headers, so Accept decides. */
function isNavigation(req: Request) {
  const mode = req.headers['sec-fetch-mode']
  if (mode !== undefined) return mode === 'navigate'
  return req.headers.accept?.includes('text/html') === true
}

/**
 * originalUrl, not req.url: Express trims the mount prefix and can re-normalise what is left,
 * and `//host/x` must be seen exactly as the client sent it.
 */
function requestedUnder(req: Request, prefix: string): string | null {
  return req.originalUrl.startsWith(prefix) ? req.originalUrl.slice(prefix.length) : null
}

/** False when the request was answered here: mounts off, a method the door does not take, or a worker script. */
function accepts(req: Request, res: Response, methods: ReadonlySet<string>) {
  if (!env.MOUNT_UPSTREAM_URL) res.status(404).json({ error: 'mounts not configured' })
  else if (!methods.has(req.method)) {
    res.set('Allow', [...methods].join(', '))
    res.status(405).json({ error: 'method not allowed' })
  } else if (req.headers['service-worker']) {
    /* a worker would keep serving the mount's pages without the sandbox */
    res.status(403).json({ error: 'mounts cannot register a service worker' })
  } else return true
  return false
}

const privateCache = (value: string) => {
  const shared = value.replace(/\bpublic\b/, 'private')
  return /\b(private|no-store)\b/.test(shared) ? shared : `private, ${shared}`
}

export const mountProxy = express.Router()

mountProxy.use(async (req, res) => {
  if (!accepts(req, res, METHODS)) return
  const sent = requestedUnder(req, MOUNT_PREFIX)
  const target = sent === null ? null : upstreamTarget(sent)
  if (target === null) return res.status(400).json({ error: 'invalid mount path' })
  if (isBuildStatusPath(target)) return serveBuildStatus(req, res, target)
  if (req.method !== 'POST' && isNavigation(req)) {
    const origin = mountOriginFor(req.headers.host, target)
    res.set('Cache-Control', 'no-store')
    if (!origin) return res.status(503).json({ error: 'mount origin not configured' })
    return res.redirect(302, `${origin}${TICKET_PREFIX}/${issueMountTicket(target)}${target || '/'}`)
  }
  proxy(req, res, target, false)
})

/** Resolve the exact origin of a hosted launch advertised to the viewer. */
export function mountLaunchOrigin(host: string | undefined, launchPath: unknown): string | null {
  if (typeof launchPath !== 'string' || !launchPath.startsWith(MOUNT_PREFIX + '/')) return null
  const target = upstreamTarget(launchPath.slice(MOUNT_PREFIX.length))
  return target === null ? null : mountOriginFor(host, target)
}

/** Doop cannot read an isolated page, so every mounted page carries the code that reports to it. */
const bridgeTag = (failed: boolean) =>
  `<script>(${mountPageBridge.toString()})(${JSON.stringify(MOUNT_PAGE_PROTOCOL)}, ${failed})</script>`

const withBridge = (html: string) => placeInHead(html, bridgeTag(false))

/** Sends the page with the bridge in it, or a stand-in that says the screen failed to load. */
function sendPage(res: Response, status: number, html: string) {
  for (const name of ['content-length', 'content-encoding', 'etag', 'last-modified', 'accept-ranges'])
    res.removeHeader(name)
  res.status(status).type('html').send(html)
}

/** The same upstream files for the isolated page, which has a ticket instead of a session. Read-only. */
export const mountFiles = express.Router()

mountFiles.use((req, res) => {
  if (!isMountHost(req.headers.host)) return res.sendStatus(404)
  res.set('Content-Security-Policy', 'sandbox allow-scripts allow-forms allow-same-origin')
  res.set('Referrer-Policy', 'no-referrer').set('X-Content-Type-Options', 'nosniff')
  if (!accepts(req, res, READ_METHODS)) return
  const match = /^\/([^/?]+)(\/.*)$/.exec(requestedUnder(req, TICKET_PREFIX) ?? '')
  const [, ticket = '', path = ''] = match ?? []
  const target = match ? upstreamTarget(path) : null
  if (target === null) return res.status(400).json({ error: 'invalid mount path' })
  if (isBuildStatusPath(target) || !isMountHost(req.headers.host, target)) return res.sendStatus(404)
  res.set('Origin-Agent-Cluster', '?1').set('Permissions-Policy', 'document-domain=()')
  if (!verifyMountTicket(ticket, target)) return res.status(401).json({ error: 'unauthorized' })
  proxy(req, res, target, true)
})

function proxy(req: Request, res: Response, target: string, ticketed: boolean) {
  /* `accepts` has answered already when it is unset */
  const base = env.MOUNT_UPSTREAM_URL!
  const upstream = new URL(base + target)
  const served = servedPath(upstream, base, target)
  if (served === null) return res.status(400).json({ error: 'invalid mount path' })
  if (isSourceFile(served)) return res.status(404).json({ error: 'not found' })

  const send = upstream.protocol === 'https:' ? httpsRequest : httpRequest
  const headers = headersFrom(req.headers, REQUEST_HEADERS)
  /* a page is rewritten, so it must arrive whole and uncompressed */
  const page = ticketed && req.method === 'GET' && isNavigation(req)
  if (page)
    for (const name of ['accept-encoding', 'if-match', 'if-modified-since', 'if-none-match', 'if-range', 'range'])
      delete headers[name]
  /* the upstream's compile gate wants its own bearer token; only those routes get it, and never the caller's own
     Authorization (not in REQUEST_HEADERS), so a Doop credential cannot leak upstream and the token cannot leak to a mount */
  if (env.MOUNT_COMPILE_TOKEN && req.method === 'POST' && TOKEN_ROUTES.has(target.split('?')[0]!)) {
    headers.authorization = `Bearer ${env.MOUNT_COMPILE_TOKEN}`
  }
  /* express.json already consumed a JSON body (the stream has ended; body-parser 2 no longer
     flags it with req._body); send it again. Any other body is still a stream. */
  let body: Buffer | undefined
  if (req.method === 'POST' && req.readableEnded) {
    body = Buffer.from(JSON.stringify(req.body))
    headers['content-length'] = String(body.length)
  } else if (req.method === 'POST' && req.headers['content-length']) {
    headers['content-length'] = req.headers['content-length']
  } else if (req.method === 'POST' && req.headers['transfer-encoding']) {
    headers['transfer-encoding'] = req.headers['transfer-encoding']
  }

  const fail = (message: string) => {
    if (res.headersSent) return res.destroy()
    if (page) return sendPage(res, 502, bridgeTag(true))
    res.status(502).json({ error: message })
  }
  const upstreamReq = send(
    upstream,
    { method: req.method, headers, timeout: idleTimeout(req.method, target) },
    (upstreamRes) => {
      /* the 30s bound is time to first byte and idle time between bytes, so a long video
         that keeps flowing is never cut off */
      const status = upstreamRes.statusCode ?? 502
      const type = String(upstreamRes.headers['content-type'] ?? '')
      if (
        !ticketed &&
        !mountOriginFor(req.headers.host) &&
        req.method !== 'POST' &&
        status < 400 &&
        !/^(application\/(json|problem\+json)|text\/plain|image\/(png|jpeg|webp|gif|avif)|video\/mp4)(?:;|$)/i.test(
          type,
        )
      ) {
        upstreamRes.resume()
        res.set('Cache-Control', 'no-store')
        return res.status(503).json({ error: 'live assets require the mount origin' })
      }
      if (status >= 300 && status < 400 && status !== 304) {
        upstreamRes.resume()
        return fail('mount upstream redirected')
      }
      res.status(status)
      for (const [name, value] of Object.entries(headersFrom(upstreamRes.headers, RESPONSE_HEADERS)))
        res.set(name, value)
      if ((req.method === 'GET' || req.method === 'HEAD') && status < 400 && isHashedAsset(target)) {
        res.set('Cache-Control', MOUNT_IMMUTABLE_CACHE)
      } else if (!upstreamRes.headers['cache-control']) {
        res.set('Cache-Control', 'private')
      }
      /* a ticket expires; a shared cache would outlive it */
      if (ticketed) res.set('Cache-Control', privateCache(String(res.get('Cache-Control'))))
      if (requestView(req)) res.set('Cache-Control', 'private, no-store')
      if (page && (status >= 400 || /^(application\/json|text\/plain)/i.test(type))) {
        upstreamRes.resume()
        return sendPage(res, status, bridgeTag(true))
      }
      if (page && status === 200 && /^text\/html/i.test(type)) {
        const chunks: Buffer[] = []
        upstreamRes.on('data', (chunk: Buffer) => chunks.push(chunk))
        upstreamRes.on('error', () => res.destroy())
        upstreamRes.on('end', () => sendPage(res, status, withBridge(Buffer.concat(chunks).toString())))
        return
      }
      if (req.method === 'HEAD') {
        upstreamRes.resume()
        return res.end()
      }
      upstreamRes.on('error', () => res.destroy())
      upstreamRes.pipe(res)
    },
  )
  upstreamReq.on('timeout', () => upstreamReq.destroy(new Error('mount upstream timed out')))
  upstreamReq.on('error', () => fail('mount upstream unavailable'))
  res.on('close', () => {
    if (!res.writableFinished) upstreamReq.destroy()
  })
  if (body) upstreamReq.end(body)
  else if (req.method === 'POST') req.pipe(upstreamReq)
  else upstreamReq.end()
}
