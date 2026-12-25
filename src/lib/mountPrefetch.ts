/**
 * RC-631: fetches a mount app's wasm into the HTTP cache before any of its pages boots, so the boot a hover or a
 * click asks for does not wait for ~20 MB. Hashed assets are served immutable (server/mountProxy.ts). Browsers
 * without link prefetch (Safari) simply skip it.
 */
import { useEffect } from 'react'
import { isSafeMountPath } from '../../shared/mountApps'
import { detectMountUrl } from './neutralMountBridge'
import { currentPageCanvas } from './pages'
import { useStore } from './store'
import { fetchBuildId, mountMetaUrl } from './mountBuild'

/** A browser that never reports a prefetch done must not hold back the next app. */
const LINK_WAIT_MS = 30_000

/** A failed app is asked again on a later page or canvas change, this many times in all. */
const MAX_TRIES = 3

/** Tries per app and build; a fetched one is set to the ceiling. */
const tries = new Map<string, number>()
let queue = Promise.resolve()

/** The wasm named by the scripts an app's `index.html` starts, as same-origin paths. */
async function appWasm(page: URL): Promise<Set<string>> {
  const read = async (url: URL) => {
    if (url.origin !== location.origin || !isSafeMountPath(url.pathname)) return ''
    const res = await fetch(url.pathname)
    if (!res.ok) throw new Error(`${url.pathname}: ${res.status}`)
    return res.text()
  }
  const index = new URL('index.html', page)
  const found = new Set<string>()
  for (const [, src] of (await read(index)).matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
    const script = new URL(src!, index)
    for (const name of (await read(script)).match(/[0-9a-f]{16,}\.wasm/g) ?? []) {
      found.add(new URL(name, script).pathname)
    }
  }
  return found
}

function prefetch(href: string): Promise<void> {
  const link = document.createElement('link')
  link.rel = 'prefetch'
  link.href = href
  return new Promise((resolve, reject) => {
    link.onload = () => resolve()
    link.onerror = () => {
      link.remove()
      reject(new Error(`${href}: prefetch failed`))
    }
    setTimeout(resolve, LINK_WAIT_MS)
    document.head.append(link)
  })
}

async function prefetchApp(mountUrl: string): Promise<void> {
  const page = new URL(mountUrl, location.origin)
  const meta = mountMetaUrl(mountUrl)
  const key = `${new URL('.', page).pathname}@${meta ? await fetchBuildId(meta) : ''}`
  const tried = tries.get(key) ?? 0
  if (tried >= MAX_TRIES) return
  tries.set(key, tried + 1)
  await Promise.all([...(await appWasm(page))].map(prefetch))
  tries.set(key, MAX_TRIES)
}

/** Prefetches each app behind these mount URLs, one app at a time. Never rejects. */
export function prefetchMounts(mountUrls: readonly string[]): Promise<void> {
  if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return Promise.resolve()
  const apps = new Map(
    mountUrls.filter(isSafeMountPath).map((url) => [new URL('.', new URL(url, location.origin)).pathname, url]),
  )
  for (const url of apps.values()) queue = queue.then(() => prefetchApp(url)).catch(() => {})
  return queue
}

/** Prefetches the open page's mount apps whenever its frames change and the browser is idle. */
export function useMountPrefetch(): void {
  useEffect(() => {
    let pending = false
    const run = () => {
      pending = false
      const frames = currentPageCanvas()?.frames ?? []
      void prefetchMounts(frames.flatMap((f) => detectMountUrl(f.html) ?? []))
    }
    const schedule = () => {
      if (pending) return
      pending = true
      /* Safari has no requestIdleCallback */
      if (window.requestIdleCallback) window.requestIdleCallback(run)
      else setTimeout(run, 1000)
    }
    schedule()
    return useStore.subscribe((s, prev) => {
      if (s.canvas !== prev.canvas || s.activePageId !== prev.activePageId) schedule()
    })
  }, [])
}
