// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Frame, ServerMessage } from '../shared/types'

/* RC-607, the hidden-tab budget. A tab hidden for 30 s leaves the room, so a busy canvas costs it nothing; it lets
   live mount pages go when a picture can stand in; it polls nothing. An unsaved edit keeps its page, and the return
   shows the current state on the canvas that never left the screen. */

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
vi.mock('../src/components/TeamAllowance', () => ({ isResidentLimit: () => false }))
vi.mock('../src/lib/api', () => ({
  api: { getBridge: vi.fn(), updateFrame: vi.fn(async () => ({})), addCanvasComment: vi.fn(), putBridge: vi.fn() },
}))

/** the room's sockets, played by the test */
const room = vi.hoisted(() => ({
  sockets: [] as { closed: boolean; sent: { type: string }[]; onmessage?: (e: { data: string }) => void }[],
}))
vi.stubGlobal(
  'WebSocket',
  class {
    static OPEN = 1
    readyState = 0
    closed = false
    sent: { type: string }[] = []
    onopen?: () => void
    constructor() {
      room.sockets.push(this)
      queueMicrotask(() => {
        this.readyState = 1
        this.onopen?.()
      })
    }
    send(data: string) {
      this.sent.push(JSON.parse(data) as { type: string })
    }
    close() {
      this.closed = true
      this.readyState = 3
    }
  },
)
/* the mount's build list never answers, which leaves its page alone */
vi.stubGlobal(
  'fetch',
  vi.fn(() => new Promise<Response>(() => {})),
)
/* every mount screen has a picture on the server */
vi.stubGlobal(
  'Image',
  class {
    onload?: () => void
    set src(_url: string) {
      queueMicrotask(() => this.onload?.())
    }
  },
)

const { api } = await import('../src/lib/api')
const { BridgeChat } = await import('../src/components/BridgeChat')
const { NeutralMountFrame } = await import('../src/components/NeutralMountFrame')
const { emptyMountState } = await import('../src/lib/neutralMountBridge')
const { useStore } = await import('../src/lib/store')
const { connect, disconnect } = await import('../src/lib/ws')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let visibility: DocumentVisibilityState = 'visible'
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })

async function turn(to: DocumentVisibilityState, thenMs = 0) {
  visibility = to
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(thenMs)
  })
}

const frame = (html: string): Frame => ({
  id: 'home',
  canvasId: 'c',
  pageId: 'first',
  name: 'home',
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  html,
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Ada',
})

async function deliver(message: ServerMessage) {
  await act(async () => room.sockets.at(-1)!.onmessage?.({ data: JSON.stringify(message) }))
}

const init = (html: string) =>
  deliver({
    type: 'init',
    canvas: {
      id: 'c',
      name: 'Canvas',
      pages: [{ id: 'first', name: 'first' }],
      frames: [frame(html)],
      createdAt: 1,
      updatedAt: 1,
    },
    loadedPageIds: ['first'],
    presences: [],
    activity: [],
    tasks: [],
    feedback: [],
    comments: [],
    decisions: [],
    proposals: [],
    selfColor: '#000',
    serverBuild: 'dev',
  } as ServerMessage)

const shownHtml = () => useStore.getState().canvas?.frames[0]?.html

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  visibility = 'visible'
  room.sockets.length = 0
  useStore.getState().setCanvas(null)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  disconnect()
  vi.useRealTimers()
})

describe('hidden tab budget', () => {
  it('takes nothing from a busy room, and shows the current state on return without clearing the canvas', async () => {
    connect('c')
    await vi.advanceTimersByTimeAsync(0)
    await init('<p>before</p>')
    await turn('hidden', 30_000)

    let changes = 0
    let blanks = 0
    const unsubscribe = useStore.subscribe((s) => {
      changes += 1
      if (!s.canvas) blanks += 1
    })
    for (let i = 0; i < 100; i++) await deliver({ type: 'frame:updated', frame: frame(`<p>${i}</p>`) } as ServerMessage)
    expect(changes).toBe(0)
    expect(room.sockets.every((socket) => socket.closed)).toBe(true)

    await turn('visible')
    expect(room.sockets).toHaveLength(2)
    expect(room.sockets[1]!.sent.map((message) => message.type)).toContain('join')
    expect(shownHtml()).toBe('<p>before</p>')
    await init('<p>now</p>')
    expect(shownHtml()).toBe('<p>now</p>')
    expect(blanks).toBe(0)
    unsubscribe()
  })

  it('stays in the room when the tab is shown again within 30 s', async () => {
    connect('c')
    await vi.advanceTimersByTimeAsync(0)
    await init('<p>before</p>')
    await turn('hidden', 29_000)
    await turn('visible', 60_000)
    expect(room.sockets).toHaveLength(1)
    expect(room.sockets[0]!.closed).toBe(false)
  })

  it('asks the chat bridge nothing while hidden, and once on return', async () => {
    vi.mocked(api.getBridge).mockResolvedValue({
      agentRef: null,
      agentName: null,
      agents: [],
      watcherSeenAt: 1,
      status: 'no_agent_selected',
    })
    await act(async () => root.render(<BridgeChat canvasId="c" />))
    await turn('hidden')
    vi.mocked(api.getBridge).mockClear()
    await act(async () => void (await vi.advanceTimersByTimeAsync(10 * 60_000)))
    expect(api.getBridge).not.toHaveBeenCalled()
    await turn('visible')
    expect(api.getBridge).toHaveBeenCalledTimes(1)
  })
})

describe('mount pages in a sleeping tab', () => {
  async function mountScreen(id: string, liveEdited: boolean) {
    /* nothing listens on this port: the page's own load fails on this machine and sends nothing out */
    const url = `http://127.0.0.1:9/api/mounts/apps/${id}/main/index.html?screen=Home`
    useStore.setState({ mountFrames: { [id]: { ...emptyMountState(url), liveEdited } } })
    connect('c')
    await act(async () => {
      root.render(<NeutralMountFrame frameId={id} url={url} title={id} width={390} height={844} />)
      await vi.advanceTimersByTimeAsync(100)
    })
  }
  const page = () => container.querySelector('iframe[data-mount-page]')

  it('lets a page go when a picture stands in, and boots it again on return', async () => {
    await mountScreen('clean', false)
    expect(page()).not.toBeNull()
    await turn('hidden', 30_000)
    expect(page()).toBeNull()
    await turn('visible', 100)
    expect(page()).not.toBeNull()
  })

  it('keeps the page that holds an unsaved edit, the same one after return', async () => {
    await mountScreen('edited', true)
    const before = page()
    expect(before).not.toBeNull()
    await turn('hidden', 30_000)
    expect(page()).toBe(before)
    await turn('visible', 100)
    expect(page()).toBe(before)
    expect(useStore.getState().mountFrames.edited?.liveEdited).toBe(true)
  })
})
