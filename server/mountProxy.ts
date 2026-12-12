import { pipeline } from 'node:stream/promises'
import express from 'express'
import { request as undiciRequest } from 'undici'
import { env } from './env.ts'

/**
 * Same-origin, authenticated proxy for mounted bundles (`/api/mounts/*`).
 *
 * A mount (the live page a frame embeds) is served by a local upstream (`MOUNT_UPSTREAM_URL`). Putting it
 * behind Doop's origin means the bundle needs the same session as the rest of the app, and the browser
 * sees one origin and one cache. The route is mounted after the `/api` session gate; the router checks
 * `req.user` itself as well, so moving it can never expose the upstream.
 *
 * It is a pipe, not a renderer: GET/HEAD only, one fixed upstream, a strict path alphabet, no redirects
 * followed, and the body is relayed still compressed (`Content-Encoding: br/gzip` untouched).
 */

/** Response headers that describe the bytes; everything else (cookies, CORS, hop-by-hop) is dropped. */
const RELAYED_HEADERS = [
  'content-type',
  'content-encoding',
  'content-length',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
  'vary',
  'cache-control',
] as const
/** Request headers that change which bytes come back. */
const FORWARDED_HEADERS = ['accept', 'accept-encoding', 'range', 'if-none-match', 'if-modified-since'] as const

export const MOUNT_IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable'
const SEGMENT = /^[A-Za-z0-9_~][A-Za-z0-9._~-]*$/
/** A content hash in the file name (`app-3f9a1c2b.wasm`, `skiko.3f9a1c2b4d.js`): its bytes never change. */
const HASHED_ASSET = /[-.][0-9a-f]{8,}\.(?:wasm|js|mjs)$/i

/** The upstream path for a request path, or null when it is not a plain relative bundle path. */
export function mountUpstreamPath(path: string): string | null {
  if (!path.startsWith('/')) return null
  const segments = path.slice(1).split('/')
  if (segments.length === 0 || segments.some((s) => !SEGMENT.test(s))) return null
  return `/${segments.join('/')}`
}

/** Hashed `.wasm`/`.js` assets are immutable; anything else keeps what the upstream said. */
export function mountCacheControl(path: string, upstream: string | undefined): string | undefined {
  return HASHED_ASSET.test(path) ? MOUNT_IMMUTABLE_CACHE_CONTROL : upstream
}

export function createMountProxyRouter(options: { upstream?: string | undefined } = {}): express.Router {
  const router = express.Router()
  const upstream = ('upstream' in options ? options.upstream : env.MOUNT_UPSTREAM_URL)?.trim()
  const base = upstream ? new URL(upstream) : null
  if (base && base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new Error('MOUNT_UPSTREAM_URL must be an http(s) URL')
  }

  router.use((req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'unauthorized' })
    next()
  })

  router.use(async (req, res) => {
    if (!base) return res.status(404).json({ error: 'mount upstream is not configured' })
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD')
      return res.status(405).json({ error: 'method not allowed' })
    }
    /* `req.path` is still percent-encoded: `%2e%2e` and `%00` fail the alphabet, they are never decoded */
    const path = mountUpstreamPath(req.path)
    if (!path) return res.status(400).json({ error: 'bad mount path' })

    const headers: Record<string, string> = {}
    for (const name of FORWARDED_HEADERS) {
      const value = req.headers[name]
      if (typeof value === 'string') headers[name] = value
    }
    const abort = new AbortController()
    res.once('close', () => abort.abort())
    try {
      /* `undici.request` hands the body over undecoded, unlike `fetch`; maxRedirections 0 keeps the
         upstream from steering this server at anything else (undici.request does not follow redirects) */
      const upstreamRes = await undiciRequest(new URL(`${base.pathname.replace(/\/$/, '')}${path}`, base), {
        method: req.method,
        headers,
        signal: abort.signal,
        headersTimeout: 10_000,
      })
      if (upstreamRes.statusCode >= 300 && upstreamRes.statusCode < 400 && upstreamRes.statusCode !== 304) {
        upstreamRes.body.destroy()
        return res.status(502).json({ error: 'mount upstream redirected' })
      }
      res.status(upstreamRes.statusCode)
      for (const name of RELAYED_HEADERS) {
        const value = upstreamRes.headers[name]
        if (typeof value === 'string') res.setHeader(name, value)
      }
      if (upstreamRes.statusCode === 200 || upstreamRes.statusCode === 206) {
        const cache = mountCacheControl(path, res.getHeader('cache-control') as string | undefined)
        if (cache) res.setHeader('cache-control', cache)
      }
      if (req.method === 'HEAD') {
        upstreamRes.body.destroy()
        return res.end()
      }
      await pipeline(upstreamRes.body, res)
    } catch {
      if (!res.headersSent) res.status(502).json({ error: 'mount upstream unavailable' })
      else res.destroy()
    }
  })

  return router
}
