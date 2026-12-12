import express from 'express'
import { request } from 'undici'
import { env } from './env.ts'

/**
 * Same-origin, session-gated door to the mount upstream (`MOUNT_UPSTREAM_URL`).
 *
 * Mounted at `/api/mounts` behind the `/api` session gate, so a request with no session never
 * gets here. The upstream is one fixed operator-set origin and path: a request only ever picks a
 * path beneath it, read-only. The body is streamed as the upstream sent it, still brotli or gzip
 * encoded, so the browser downloads the compressed bytes once and its HTTP cache keeps them.
 */

export const MOUNT_IMMUTABLE_CACHE = 'public, max-age=31536000, immutable'

/** `engine-3f9a1c2b.wasm`, `index.4e5d6f7a8b.js`, or webpack `658820f72b4617efb380.wasm`: a content-hashed asset. */
const HASHED_ASSET = /^(?:.*[-.][A-Za-z0-9_]{8,}|[0-9a-f]{16,})\.(?:wasm|m?js|css)$/i

/** Request headers the upstream may see. Never the cookie or any credential. */
const FORWARDED_REQUEST = [
  'accept',
  'accept-encoding',
  'accept-language',
  'range',
  'if-none-match',
  'if-modified-since',
]
/** Response headers the browser may see. */
const FORWARDED_RESPONSE = [
  'content-type',
  'content-encoding',
  'content-length',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
  'vary',
]

/** The path segments under the mount, or null when any one tries to leave it. */
function safeSegments(rawPath: string): string[] | null {
  const out: string[] = []
  for (const raw of rawPath.split('/')) {
    if (raw === '') continue
    let seg: string
    try {
      seg = decodeURIComponent(raw)
    } catch {
      return null
    }
    if (seg === '.' || seg === '..' || /[/\\\0]/.test(seg)) return null
    out.push(encodeURIComponent(seg))
  }
  return out
}

export function createMountProxyRouter(): express.Router {
  const router = express.Router()

  router.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next()
    res.setHeader('Allow', 'GET, HEAD')
    res.status(405).json({ error: 'method not allowed' })
  })

  router.get('/*', async (req, res) => {
    const base = env.MOUNT_UPSTREAM_URL?.trim()
    if (!base) return res.status(404).json({ error: 'mount upstream is not configured' })
    const segments = safeSegments((req.params as Record<string, string | undefined>)['0'] ?? '')
    if (!segments) return res.status(400).json({ error: 'bad mount path' })

    const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : ''
    const target = `${base.replace(/\/+$/, '')}/${segments.join('/')}${query}`
    const headers: Record<string, string> = {}
    for (const name of FORWARDED_REQUEST) {
      const v = req.headers[name]
      if (typeof v === 'string') headers[name] = v
    }
    const abort = new AbortController()
    res.once('close', () => abort.abort())
    try {
      const method = req.method === 'HEAD' ? 'HEAD' : 'GET'
      const up = await request(target, { method, headers, signal: abort.signal })
      /* undici does not follow redirects, and one could name any host: pass nothing of it on */
      if (up.statusCode >= 300 && up.statusCode < 400 && up.statusCode !== 304) {
        up.body.destroy()
        return res.status(502).json({ error: 'mount upstream redirected' })
      }
      res.status(up.statusCode)
      for (const name of FORWARDED_RESPONSE) {
        const v = up.headers[name]
        if (v !== undefined) res.setHeader(name, v)
      }
      const last = segments[segments.length - 1] ?? ''
      res.setHeader(
        'Cache-Control',
        up.statusCode < 400 && HASHED_ASSET.test(last) ? MOUNT_IMMUTABLE_CACHE : 'no-cache',
      )
      if (req.method === 'HEAD') {
        up.body.destroy()
        return res.end()
      }
      up.body.on('error', () => res.destroy())
      up.body.pipe(res)
    } catch {
      if (abort.signal.aborted) return
      if (res.headersSent) return res.destroy()
      res.status(502).json({ error: 'mount upstream unreachable' })
    }
  })

  return router
}
