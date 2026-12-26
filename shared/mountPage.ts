/**
 * What an isolated mount page (RC-549) tells Doop about itself, since Doop can no longer read its document.
 * The server puts `mountPageBridge` into every mounted HTML page.
 */

export const MOUNT_PAGE_PROTOCOL = 'doop-page/v1'

/** The mount's canvas, with the DOM names so it stands in for the element in size checks. */
export interface MountPageCanvas {
  width: number
  height: number
  clientWidth: number
  clientHeight: number
}

export type MountPageMessage =
  | {
      protocol: typeof MOUNT_PAGE_PROTOCOL
      type: 'page:state'
      canvas: MountPageCanvas | null
      dpr: number
      innerWidth: number
      innerHeight: number
      background: string
      /** the `host:setViewportCrop` this frame of the page was drawn after */
      received?: unknown
    }
  | { protocol: typeof MOUNT_PAGE_PROTOCOL; type: 'page:error' }
  /** `path` under the page's app/branch; the bytes, or null, come back over the message's port */
  | { protocol: typeof MOUNT_PAGE_PROTOCOL; type: 'page:wasm'; path: string }

/**
 * @isolated - sent into the mounted page as source text, so it may use only its arguments and browser globals.
 * `failed` marks the stand-in page for an error answer.
 */
export function mountPageBridge(protocol: string, failed: boolean) {
  const send = (message: Record<string, unknown>) => window.parent.postMessage({ protocol, ...message }, '*')
  if (window.parent === window) return
  if (failed) return send({ type: 'page:error' })

  /* a sandboxed page keeps no HTTP cache between loads: Doop's page fetches the app's wasm and hands it over */
  const scope = /^\/api\/mount-files\/[^/]+\/apps\/[^/]+\/[^/]+\//.exec(window.location.pathname)?.[0]
  const nativeFetch = window.fetch.bind(window)
  const fromDoop = (path: string) =>
    new Promise<ArrayBuffer | null>((resolve) => {
      const { port1, port2 } = new MessageChannel()
      const giveUp = window.setTimeout(() => resolve(null), 3000)
      port1.onmessage = (event) => {
        window.clearTimeout(giveUp)
        if (event.data === 'fetching') return
        port1.close()
        resolve(event.data)
      }
      window.parent.postMessage({ protocol, type: 'page:wasm', path }, '*', [port2])
    })
  if (scope) {
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : null
      const url = new URL(request ? request.url : String(input), document.baseURI)
      const wasm =
        (init?.method ?? request?.method ?? 'GET') === 'GET' &&
        url.origin === window.location.origin &&
        url.pathname.startsWith(scope) &&
        url.pathname.endsWith('.wasm')
      const body = wasm ? await fromDoop(url.pathname.slice(scope.length)) : null
      return body ? new Response(body, { headers: { 'content-type': 'application/wasm' } }) : nativeFetch(input, init)
    }
  }

  let canvas: HTMLCanvasElement | null = null
  let crop: { value: unknown } | null = null
  let last = ''
  const find = (root: Document | ShadowRoot): HTMLCanvasElement | null => {
    const hit = root.querySelector('canvas')
    if (hit) return hit
    for (const el of root.querySelectorAll('*')) {
      const nested = el.shadowRoot ? find(el.shadowRoot) : null
      if (nested) return nested
    }
    return null
  }
  const report = () => {
    if (!canvas?.isConnected) {
      canvas = find(document)
      if (canvas) new MutationObserver(report).observe(canvas, { attributeFilter: ['width', 'height'] })
    }
    const state = {
      type: 'page:state',
      canvas: canvas && {
        width: canvas.width,
        height: canvas.height,
        clientWidth: canvas.clientWidth,
        clientHeight: canvas.clientHeight,
      },
      dpr: window.devicePixelRatio,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      background: document.body ? getComputedStyle(document.body).backgroundColor : '',
    }
    const next = JSON.stringify(state)
    if (next === last && !crop) return
    last = next
    send(crop ? { ...state, received: crop.value } : state)
    crop = null
  }

  const raf = window.requestAnimationFrame.bind(window)
  window.requestAnimationFrame = (callback) =>
    raf((time) => {
      try {
        callback(time)
      } finally {
        report()
      }
    })
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.data?.type !== 'host:setViewportCrop') return
    crop = { value: event.data.crop ?? null }
    /* after the page's own handler and its draw */
    raf(() => raf(report))
  })
  window.addEventListener('resize', () => raf(report))
  window.addEventListener('load', report)
  /* the frame is going away: give the GPU memory back now (WebKit keeps it otherwise) */
  const release = (root: Document | ShadowRoot) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) release(el.shadowRoot)
      if (!(el instanceof HTMLCanvasElement)) continue
      const gl = el.getContext('webgl2') ?? el.getContext('webgl')
      gl?.getExtension('WEBGL_lose_context')?.loseContext()
      el.width = el.height = 1
    }
  }
  window.addEventListener('pagehide', () => release(document))
  report()
}
