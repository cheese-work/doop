/**
 * RC-549: an isolated mount page starts each load without the app's cached wasm, so it asks Doop's page, which fetches
 * it with the viewer's session and HTTP cache. The frame's own address decides which app/branch it may read.
 */
import { MOUNT_PAGE_PROTOCOL } from '../../shared/mountPage'

const MOUNT_APP = /^\/api\/mounts\/apps\/[^/]+\/[^/]+\//
/* every segment starts with a letter, digit, `_` or `-`, and none holds `%`: nothing can climb out of the app */
const WASM_FILE = /^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.wasm$/

export function mountWasmUrl(frameSrc: string, path: unknown): string | null {
  const src = new URL(frameSrc, window.location.href)
  const scope = MOUNT_APP.exec(src.pathname)?.[0]
  if (!scope || src.origin !== window.location.origin || typeof path !== 'string' || !WASM_FILE.test(path)) return null
  return `${src.origin}${scope}${path}`
}

async function onWasmRequest(event: MessageEvent) {
  const data = event.data as { protocol?: unknown; type?: unknown; path?: unknown } | null
  const port = event.ports[0]
  if (data?.protocol !== MOUNT_PAGE_PROTOCOL || data.type !== 'page:wasm' || !port) return
  const frame = [...document.querySelectorAll('iframe')].find((el) => el.contentWindow === event.source)
  const url = frame && mountWasmUrl(frame.src, data.path)
  if (!url) return port.postMessage(null)
  port.postMessage('fetching')
  try {
    const response = await fetch(url, { credentials: 'same-origin', redirect: 'error' })
    const body = response.ok ? await response.arrayBuffer() : null
    port.postMessage(body, body ? [body] : [])
  } catch {
    port.postMessage(null)
  }
}

let installed = false

export function installMountWasm(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  window.addEventListener('message', (event) => void onWasmRequest(event))
}
