import { createHash } from 'node:crypto'
import express, { type Response } from 'express'
import * as storage from './storage.ts'

/**
 * Doop's copies of images from a known source (Iconify icons, Pexels photos), served from Doop's
 * own origin. A frame hotlinking another host rendered blank in screenshots and exports on and off,
 * since the hosted renderer fetches outside pages itself, while Doop's own /a/ assets always loaded.
 * Each image is fetched from its source once: it is kept in the bucket (<provider>/<sha256 of the source
 * URL>.<ext>) and a small in-memory LRU, so restarts and a source outage leave every image already
 * used loading. Only the source URLs a caller builds and validates reach here.
 */

/** Too many images are being fetched from the source at once: try again shortly. */
class CopiesBusyError extends Error {
  constructor(provider: string) {
    super(`${provider} fetches are busy`)
  }
}

export interface CopyOptions {
  /** the source: the bucket folder, and the name in logs */
  provider: 'iconify' | 'pexels'
  maxBytes: number
  /** entries held in memory */
  cacheLimit: number
  /** source fetches at once, and how many more may wait */
  maxActive: number
  maxWaiting: number
  timeoutMs: number
  /** how a source URL is fetched, when not with a plain fetch (icons try a list of hosts) */
  fetch?: (url: string, init: RequestInit) => Promise<globalThis.Response>
}

export interface Copy {
  body: Buffer
  mime: string
}

const EXT_MIME: Record<string, string> = { svg: 'image/svg+xml', jpeg: 'image/jpeg', png: 'image/png' }

/** The image type a source URL names by its extension. */
function typeOf(url: string): { ext: string; mime: string } | null {
  const ext = /\.([a-z]+)(?:\?|$)/.exec(new URL(url).pathname + '?')?.[1]
  const normal = ext === 'jpg' ? 'jpeg' : ext
  return normal && EXT_MIME[normal] ? { ext: normal, mime: EXT_MIME[normal] } : null
}

export function hostedCopies(options: CopyOptions) {
  /* insertion order is recency: a hit moves to the back, the front is evicted */
  const cache = new Map<string, Copy>()
  const inFlight = new Map<string, Promise<Copy | null>>()
  let active = 0
  const waiting: (() => void)[] = []

  function remember(url: string, copy: Copy) {
    cache.delete(url)
    cache.set(url, copy)
    if (cache.size > options.cacheLimit) cache.delete(cache.keys().next().value!)
  }

  async function limited<T>(work: () => Promise<T>): Promise<T> {
    if (active >= options.maxActive) {
      if (waiting.length >= options.maxWaiting) throw new CopiesBusyError(options.provider)
      await new Promise<void>((resolve) => waiting.push(resolve))
    }
    active++
    try {
      return await work()
    } finally {
      active--
      waiting.shift()?.()
    }
  }

  async function fetchSource(url: string, mime: string): Promise<Buffer | null> {
    const init: RequestInit = { redirect: 'error', signal: AbortSignal.timeout(options.timeoutMs) }
    const res = await (options.fetch ? options.fetch(url, init) : fetch(url, init))
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`${options.provider} fetch failed: HTTP ${res.status}`)
    if (!res.headers.get('content-type')?.startsWith(mime))
      throw new Error(`${options.provider} fetch returned no ${mime}`)
    const declared = Number(res.headers.get('content-length'))
    if (declared > options.maxBytes) throw new Error(`${options.provider} image is too large`)
    const body = Buffer.from(await res.arrayBuffer())
    if (body.length > options.maxBytes) throw new Error(`${options.provider} image is too large`)
    return body
  }

  /** The bucket's copy, else the source's (stored for next time). A bucket that fails is skipped, not fatal. */
  async function load(url: string): Promise<Copy | null> {
    const type = typeOf(url)
    if (!type) return null
    const key = `${options.provider}/${createHash('sha256').update(url).digest('hex')}.${type.ext}`
    const stored = await storage.getObject(key).catch(() => null)
    if (stored) return { body: stored, mime: type.mime }
    const body = await limited(() => fetchSource(url, type.mime))
    if (!body) return null
    await storage
      .putObject(key, body, type.mime)
      .catch((error: unknown) => console.warn(`[${options.provider}] store`, error))
    return { body, mime: type.mime }
  }

  /** One image, from memory, the bucket or its source; null when the source has no such image. */
  async function get(url: string): Promise<Copy | null> {
    const cached = cache.get(url)
    if (cached) {
      remember(url, cached)
      return cached
    }
    let pending = inFlight.get(url)
    if (!pending) {
      pending = load(url).finally(() => inFlight.delete(url))
      inFlight.set(url, pending)
    }
    const copy = await pending
    if (copy) remember(url, copy)
    return copy
  }

  return { get }
}

type CopyResponse = { status: number; headers?: Record<string, string>; body?: Buffer }

/** Use the same extended parser as server/index.ts for renderer requests, including repeated
 *  and nested options that the provider validators reject as non-string values. */
export const parseCopyQuery = express().set('query parser', 'extended').get('query parser fn') as (
  query: string,
) => Record<string, unknown>

/** The shared response for the public route and the in-process renderer. */
export async function copyResponse(loading: Promise<Copy | null> | null, cacheControl: string): Promise<CopyResponse> {
  try {
    const copy = await loading
    if (!copy) return { status: 404 }
    const headers: Record<string, string> = {
      'Content-Type': copy.mime,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
      /* CSS mask-image fetches with CORS from a sandboxed frame's opaque origin */
      'Access-Control-Allow-Origin': '*',
    }
    /* an SVG opened as a document can script: neuter it, as /a/ does */
    if (copy.mime === 'image/svg+xml')
      headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'"
    return { status: 200, headers, body: copy.body }
  } catch (error) {
    if (error instanceof CopiesBusyError) return { status: 503, headers: { 'Retry-After': '2' } }
    return { status: 502 }
  }
}

export async function sendCopy(res: Response, loading: Promise<Copy | null> | null, cacheControl: string) {
  const { status, headers, body } = await copyResponse(loading, cacheControl)
  for (const [name, value] of Object.entries(headers ?? {})) res.set(name, value)
  res.status(status)
  if (body) res.send(body)
  else res.end()
}
