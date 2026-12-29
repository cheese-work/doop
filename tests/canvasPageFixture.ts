import type { Page } from 'puppeteer-core'
import type { WireComponentDef } from '../shared/components'
import type { MountNode, MountRefusal } from '../src/lib/neutralMountBridge'
import type { DesignToken } from '../shared/designTokens'
import type { AgentTask, Canvas, CanvasPageInfo, ElementComment, Frame, Presence } from '../shared/types'
import { fixtureUrl } from './browser'

declare global {
  interface Window {
    canvasPageHarness: {
      seed: (frames: Frame[], canvas?: Partial<Canvas>, comments?: ElementComment[]) => void
      /** the page list as the room would send it after someone's edit */
      setPages: (pages: CanvasPageInfo[]) => void
      /** each frame's id, x and width as the store holds them */
      frames: () => { id: string; x: number; width: number }[]
      selectedFrameId: () => string | null
      /** the canvas's tokens as the room's `tokens` message would set them */
      setTokens: (tokens: DesignToken[], themes: string[]) => void
      /** a component as the room's `component` message would set it */
      setComponent: (component: WireComponentDef) => void
      /** the agents' tasks as the room's init would carry them */
      setTasks: (tasks: AgentTask[]) => void
      setPresences: (presences: Presence[]) => void
      /** the frame's HTML as the store holds it */
      frameHtml: (id: string) => string
      patchFrame: (id: string, patch: Partial<Frame>) => void
      selectedFrameIds: () => string[]
      setViewport: (x: number, y: number, zoom: number) => void
      viewport: () => { x: number; y: number; zoom: number }
      /** the layer selected inside mount frame `id`, or null */
      mountSelection: (id: string) => string | null
      setPlayback: (id: string, paused: boolean) => boolean
      /** a property edit of a mount's layer, as the inspector sends it; the refusal when the host does not send it */
      setProp: (id: string, nodeId: string, key: string, value: string | number) => MountRefusal | null
      mountScreen: (id: string) => string | null
      sendMountDraft: (id: string) => boolean
      /** mount frame `id`'s layers, as the host last heard them */
      mountNodes: (id: string) => MountNode[]
      /** pan by `dx` screen px a frame for `frames` frames; each frame's interval in ms */
      pan: (dx: number, frames: number) => Promise<number[]>
      /** ids of the mount frames whose page said `mount:ready` */
      readyMounts: () => string[]
      setMountLoadLimits: (slowMs: number, failMs: number) => void
      exportMount: (id: string) => Promise<{ png: boolean; atRest?: boolean; reason?: string }>
      /** the canvas tool in use */
      tool: () => string
    }
  }
}

/** A frame on canvas `c`, the one the fixture opens. */
export function canvasFrame(frame: Pick<Frame, 'id' | 'name' | 'x' | 'y' | 'width' | 'height'>): Frame {
  return { canvasId: 'c', html: '<body></body>', createdAt: 0, updatedAt: 0, updatedBy: 'Tester', ...frame }
}

/**
 * Open the real canvas page on `frames` with no backend behind it, for tests
 * whose subject is what the browser does with the page: the room's socket
 * never opens, the session is a signed-in person, and every other API call is
 * answered with an empty object. `search` is the page URL's query, as a deep
 * link carries it. `answers` replaces the empty object for the API paths it
 * names. `canvas` is anything else the room's canvas would carry:
 * its pages, or the `landingPageId` the server sends for a library canvas.
 */
export async function openCanvasPage(
  page: Page,
  frames: Frame[],
  search = '',
  canvas: Partial<Canvas> = {},
  answers: Record<string, unknown> = {},
): Promise<void> {
  await prepareCanvasPage(page, answers)
  await showCanvasPage(page, frames, search, canvas)
}

/** The stubs alone, for a test that has something to do before the page loads. `documents` answers the API paths it
 *  names with an HTML page instead (a mount served from `/api/mounts/…`). */
export async function prepareCanvasPage(
  page: Page,
  answers: Record<string, unknown> = {},
  documents: Record<string, string> = {},
  /** a mount server (erus `serve.mjs`) answering `/api/mounts/*`, as the Doop server's mount proxy would */
  mountUpstream?: string,
): Promise<void> {
  await page.evaluateOnNewDocument(() => {
    const paints = new Map<unknown, unknown>()
    Object.assign(window, { fixturePaints: paints })
    window.addEventListener('message', (e) => e.data?.fixturePaint && paints.set(e.source, e.data.fixturePaint))
    Object.defineProperty(window, 'WebSocket', {
      value: class {
        readyState = 0
        static OPEN = 1
        close() {}
      },
    })
  })
  await page.setRequestInterception(true)
  page.on('request', (request) => {
    if (request.isInterceptResolutionHandled()) return
    const url = new URL(request.url())
    const path = url.pathname
    if (!path.startsWith('/api/')) return void request.continue()
    if (mountUpstream && path.startsWith('/api/mounts/'))
      return void fetch(`${mountUpstream}${path.slice('/api/mounts'.length)}${url.search}`, {
        headers: { 'accept-encoding': 'identity' },
      })
        .then(async (r) => {
          const contentType = r.headers.get('content-type') ?? 'application/octet-stream'
          await request.respond({ status: r.status, contentType, body: Buffer.from(await r.arrayBuffer()) })
        })
        .catch(() => request.abort())
    const document = documents[path]
    if (document !== undefined) return void request.respond({ status: 200, contentType: 'text/html', body: document })
    const body =
      path in answers
        ? answers[path]
        : path === '/api/auth/get-session'
          ? { user: { id: 'u', name: 'Tester', email: 'tester@test.dev' }, session: { id: 's', userId: 'u' } }
          : path === '/api/canvases/c/fonts'
            ? []
            : /* the fork's chat bridge reads `agents` off its answer */
              path === '/api/canvases/c/bridge'
              ? { agentRef: null, agentName: null, agents: [], watcherSeenAt: null, status: 'no_agent_selected' }
              : {}
    void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
}

/** Load the fixture, or load it again, on a prepared page. */
export async function showCanvasPage(
  page: Page,
  frames: Frame[],
  search = '',
  canvas: Partial<Canvas> = {},
  comments?: ElementComment[],
): Promise<void> {
  await page.goto(fixtureUrl(`canvasPage.html${search}`))
  await page.waitForFunction(() => !!window.canvasPageHarness && !!document.querySelector('.stage'))
  await page.evaluate(
    (frames, canvas, comments) => window.canvasPageHarness.seed(frames, canvas, comments),
    frames,
    canvas,
    comments,
  )
  /* A comment link can move the camera away from the frames. An empty canvas shows its Layers rail. */
  await page.waitForSelector(
    frames.length ? '[data-frame-title], [data-comment-thread-anchor]' : '[data-slot="pages-panel"]',
  )
}
