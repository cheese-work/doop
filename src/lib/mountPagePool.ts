/* RC-447: mount pages let go are kept, and a frame needing one of the same build switches it (`host:setScreen`) instead
   of booting. Only `moveBefore` moves an iframe without reloading it (losing its WebGL context): without, none are kept. */
import { MAX_LIVE_MOUNTS } from './frameCulling'

type Movable = Element & { moveBefore(node: Node, child: Node | null): void }

export const canKeepMountPages = () => typeof Element !== 'undefined' && 'moveBefore' in Element.prototype

/** Pages with the same key serve each other: the page URL without its screen. Null: no screen to switch. */
export function mountPageKey(src: string): string | null {
  const u = new URL(src, window.location.origin)
  if (!u.searchParams.get('screen') || u.searchParams.has('component')) return null
  /* `v` is the build's cache buster: the frame taking the page checks the build it was loaded with */
  for (const name of ['screen', 'v']) u.searchParams.delete(name)
  return u.toString()
}

const parked: { key: string; el: HTMLIFrameElement; release: (el: HTMLIFrameElement) => void }[] = []
let lot: HTMLDivElement | null = null

/** Keep `el` for the next frame that can use it. False: it cannot be kept, and the caller lets it go. */
export function parkMountPage(el: HTMLIFrameElement, release: (el: HTMLIFrameElement) => void): boolean {
  const key = canKeepMountPages() && el.isConnected ? mountPageKey(el.getAttribute('src') ?? '') : null
  if (!key) return false
  if (!lot?.isConnected) {
    lot = document.createElement('div')
    lot.setAttribute('aria-hidden', 'true')
    /* off screen and unseen, but laid out: `display: none` would size the page's canvas to nothing */
    lot.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none'
    document.body.appendChild(lot)
  }
  ;(lot as Movable).moveBefore(el, null)
  parked.push({ key, el, release })
  return true
}

/** A kept page for `src`, moved into `host`; null when there is none. */
export function takeMountPage(src: string, host: Element): HTMLIFrameElement | null {
  const key = canKeepMountPages() && host.isConnected ? mountPageKey(src) : null
  const i = key ? parked.findIndex((p) => p.key === key) : -1
  if (i < 0) return null
  const [{ el }] = parked.splice(i, 1) as [(typeof parked)[number]]
  ;(host as Movable).moveBefore(el, null)
  return el
}

/** Let kept pages go, oldest first, until at most `keep` are left: a kept page holds a live context like a shown one. */
export function dropParkedMountPages(keep = 0): void {
  while (parked.length > keep) {
    const { el, release } = parked.shift()!
    release(el)
    el.remove()
  }
}

/** Before a new page boots: every mount page in the document, kept ones included, stays within the live cap. */
export function makeRoomForMountPage(): void {
  const excess = document.querySelectorAll('iframe[data-mount-page]').length - (MAX_LIVE_MOUNTS - 1)
  dropParkedMountPages(Math.max(0, parked.length - Math.max(0, excess)))
}
