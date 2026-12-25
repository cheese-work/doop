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

const done = new Set<string>()
let queue = Promise.resolve()

/** The script an app's page starts with: `cooper.js`, else the first one `index.html` names. */
async function entryScript(page: URL): Promise<{ url: URL; text: string } | null> {
  const read = async (url: URL) => {
    if (url.origin !== location.origin || !isSafeMountPath(url.pathname)) return null
    const res = await fetch(url.pathname)
    return res.ok ? res.text() : null
  }
  const cooper = new URL('cooper.js', page)
  const text = await read(cooper)
  if (text !== null) return { url: cooper, text }
  const index = new URL('index.html', page)
  const src = /<script\b[^>]*\bsrc=["']([^"']+)["']/i.exec((await read(index)) ?? '')?.[1]
  if (!src) return null
  const url = new URL(src, index)
  const named = await read(url)
  return named === null ? null : { url, text: named }
}

function prefetch(href: string): Promise<void> {
  const link = document.createElement('link')
  link.rel = 'prefetch'
  link.href = href
  return new Promise((resolve) => {
    link.onload = link.onerror = () => resolve()
    setTimeout(resolve, LINK_WAIT_MS)
    document.head.append(link)
  })
}

async function prefetchApp(mountUrl: string): Promise<void> {
  const page = new URL(mountUrl, location.origin)
  const meta = mountMetaUrl(mountUrl)
  const key = `${new URL('.', page).pathname}@${meta ? await fetchBuildId(meta) : ''}`
  if (done.has(key)) return
  done.add(key)
  const script = await entryScript(page)
  const names = new Set(script?.text.match(/[0-9a-f]{16,}\.wasm/g))
  await Promise.all([...names].map((name) => prefetch(new URL(name, script!.url).pathname)))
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
