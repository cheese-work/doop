/* RC-447: mount pages let go are kept, and a frame needing one of the same build switches it (`host:setScreen`) instead
   of booting. Only `moveBefore` moves an iframe without reloading it (losing its WebGL context): without, none are kept. */
import { MAX_LIVE_MOUNTS } from './frameCulling'
import { mountMetaUrl } from './mountBuild'
import { isTabAsleep, subscribeTabSleep } from './tabSleep'

type Movable = Element & { moveBefore(node: Node, child: Node | null): void }

/** Pages with the same key serve each other: the page URL without its screen. Null: no screen to switch. */
export function mountPageKey(src: string): string | null {
  const u = new URL(src, window.location.origin)
  if (!u.searchParams.get('screen') || u.searchParams.has('component')) return null
  u.searchParams.delete('screen') // `v`, the build id, stays: a page only serves frames of its own build
  return u.toString()
}

const PARKED_PAGE_MS = 2000
let parkTimer = 0
const parked: { key: string; el: HTMLIFrameElement; release: (el: HTMLIFrameElement) => void }[] = []
let lot: HTMLDivElement | null = null
/** meta.json URL → the build last read there: a page booted after that read runs it or a newer one. */
export const mountBuildsRead = new Map<string, string>()

const firstBuild = new WeakMap<HTMLIFrameElement, { promise: Promise<string>; resolve: (id: string) => void }>()
export function mountPageBuild(page: HTMLIFrameElement): Promise<string> {
  if (page.dataset.mountBuild) return Promise.resolve(page.dataset.mountBuild)
  let first = firstBuild.get(page)
  if (!first) {
    let resolve!: (id: string) => void
    const promise = new Promise<string>((done) => {
      resolve = done
    })
    firstBuild.set(page, (first = { promise, resolve }))
  }
  return first.promise
}
export function recordMountPageBuild(page: HTMLIFrameElement, id: string): void {
  void mountPageBuild(page)
  firstBuild.get(page)?.resolve(id)
}
export function parkMountPage(el: HTMLIFrameElement, release: (el: HTMLIFrameElement) => void): boolean {
  const src = el.getAttribute('src') ?? ''
  const key = 'moveBefore' in Element.prototype && el.isConnected ? mountPageKey(src) : null
  /* a hosted page booted before any read of its build may be stale without anything saying so: not kept */
  if (!key || (mountMetaUrl(src) && !el.dataset.mountBuild)) return false
  if (!lot?.isConnected) {
    lot = document.createElement('div')
    lot.setAttribute('aria-hidden', 'true')
    /* off screen and unseen, but laid out: `display: none` would size the page's canvas to nothing */
    lot.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none'
    document.body.appendChild(lot)
  }
  ;(lot as Movable).moveBefore(el, null)
  parked.push({ key, el, release })
  window.clearTimeout(parkTimer)
  parkTimer = window.setTimeout(dropParkedMountPages, PARKED_PAGE_MS)
  return true
}

export function takeMountPage(src: string, host: Element): HTMLIFrameElement | null {
  const key = host.isConnected ? mountPageKey(src) : null
  const i = key ? parked.findIndex((p) => p.key === key) : -1
  if (i < 0) return null
  const [{ el }] = parked.splice(i, 1) as [(typeof parked)[number]]
  if (!parked.length) window.clearTimeout(parkTimer)
  ;(host as Movable).moveBefore(el, null)
  return el
}

/** Let kept pages go, oldest first, until at most `keep` are left: a kept page holds a live context like a shown one. */
export function dropParkedMountPages(keep = 0): void {
  if (!keep) window.clearTimeout(parkTimer)
  while (parked.length > keep) {
    const { el, release } = parked.shift()!
    release(el)
    el.remove()
  }
}

/* RC-607: a sleeping tab keeps no spare pages */
subscribeTabSleep(() => isTabAsleep() && dropParkedMountPages())

/** Before a new page boots: every mount page in the document, kept ones included, stays within the live cap. */
export function makeRoomForMountPage(): void {
  const excess = document.querySelectorAll('iframe[data-mount-page]').length - (MAX_LIVE_MOUNTS - 1)
  dropParkedMountPages(Math.max(0, parked.length - Math.max(0, excess)))
}
