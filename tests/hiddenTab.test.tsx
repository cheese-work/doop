// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Frame, ServerMessage } from '../shared/types'
import type { MountNode } from '../src/lib/neutralMountBridge'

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
const { addMountStackItem, emptyMountState, setMountProp, toggleMountStackItem } =
  await import('../src/lib/neutralMountBridge')
const { useStore } = await import('../src/lib/store')
const { connect, disconnect, loadFramePages } = await import('../src/lib/ws')
const { savedByOthersSince } = await import('../src/lib/theirSaves')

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

/* a frame on a page the room has not sent */
const far: Frame = { ...frame('<p>far</p>'), id: 'far', pageId: 'second' }

const init = (html: string, { frames = [frame(html)], loaded = ['first'], streams = [] as unknown[] } = {}) =>
  deliver({
    type: 'init',
    canvas: {
      id: 'c',
      name: 'Canvas',
      pages: [
        { id: 'first', name: 'first' },
        { id: 'second', name: 'second' },
      ],
      frames,
      createdAt: 1,
      updatedAt: 1,
    },
    loadedPageIds: loaded,
    streams,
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
    const actor = { clientId: 'other', name: 'Other', color: '#f00' }
    for (let i = 0; i < 100; i++)
      await deliver({ type: 'frame:updated', frame: frame(`<p>${i}</p>`), actor } as unknown as ServerMessage)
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

  /* `init` is the only word of it: the room sent no `frame:updated` while the tab was away (RC-607) */
  it('records that someone else saved a frame while the tab slept', async () => {
    connect('c')
    await vi.advanceTimersByTimeAsync(0)
    await init('<p>before</p>')
    await turn('hidden', 30_000)
    await turn('visible')
    await init('', { frames: [{ ...frame('<p>theirs</p>'), updatedAt: 2 }] })
    expect(savedByOthersSince('home', 1)).toBe(true)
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

  /* the room's answer can end the wait that opened it, inside `init` */
  async function waitForFarPage() {
    connect('c')
    await vi.advanceTimersByTimeAsync(0)
    await init('', { frames: [frame('<p>a</p>'), far] })
  }
  const answers = {
    'the page arrives': { frames: [frame('<p>a</p>'), far], loaded: ['first', 'second'] },
    'the frame was deleted': { frames: [frame('<p>a</p>')], loaded: ['first'] },
  }

  it.each(Object.entries(answers))('leaves the room again when %s in a sleeping tab', async (_, answer) => {
    await waitForFarPage()
    await turn('hidden', 30_000)
    const wait = loadFramePages(['far']).catch(() => {})
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
    expect(room.sockets).toHaveLength(2)
    await init('', answer)
    await wait
    expect(room.sockets[1]!.closed).toBe(true)
    expect(useStore.getState().connected).toBe(false)
    expect(useStore.getState().roomJoin).toBe(0)
  })

  it.each(Object.entries(answers))('stays in the room when %s in a shown tab', async (_, answer) => {
    await waitForFarPage()
    const wait = loadFramePages(['far']).catch(() => {})
    await init('', answer)
    await wait
    expect(room.sockets).toHaveLength(1)
    expect(room.sockets[0]!.closed).toBe(false)
    expect(useStore.getState().roomJoin).toBeGreaterThan(0)
  })

  it('reads the library again on return when something already brought the room back', async () => {
    await waitForFarPage()
    await turn('hidden', 30_000)
    const wait = loadFramePages(['far'])
    const before = useStore.getState().libraryTick
    await turn('visible')
    expect(room.sockets).toHaveLength(2)
    expect(useStore.getState().libraryTick).toBe(before + 1)
    await init('', answers['the page arrives'])
    await wait
  })

  it('learns which frames are still streaming when it joins again', async () => {
    connect('c')
    await vi.advanceTimersByTimeAsync(0)
    await init('<p>before</p>')
    await turn('hidden', 30_000)
    await turn('visible')
    const actor = { clientId: 'agent', name: 'Agent', color: '#f00' }
    await init('<p>half', { streams: [{ frameId: 'home', actor }] })
    expect(useStore.getState().streams).toEqual({ home: actor })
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

  const item = { id: 'i', catalogId: 'blur', name: 'Blur', category: 'effect', args: {}, enabled: true, editable: true }
  const node = {
    id: 'n',
    name: 'Box',
    kind: 'Box',
    bounds: { x: 0, y: 0, width: 10, height: 10 },
    ownership: 'LOCAL',
    usedInCount: 1,
    props: { 'stack.i.radius': { label: 'Radius', group: 'layout', kind: 'number', value: 1, editable: true } },
    children: [],
    stack: [item],
  } as unknown as MountNode
  /* sent to the page, with no answer and no new tree yet */
  const unconfirmed = {
    'stack value': (id: string) => expect(setMountProp(id, 'n', 'stack.i.radius', 2)).toBeNull(),
    'stack toggle': (id: string) => toggleMountStackItem(id, 'n', 'i', false),
    'added stack item': (id: string) => addMountStackItem(id, 'n', 'blur'),
  }

  it.each(Object.entries(unconfirmed))('keeps the page with an unconfirmed %s', async (kind, edit) => {
    const id = kind.replaceAll(' ', '-')
    await mountScreen(id, false)
    const before = page()
    await act(async () => {
      useStore.getState().patchMountFrame(id, {
        nodes: [node],
        stackCatalog: { label: 'Effects', items: [{ id: 'blur', name: 'Blur', category: 'effect', defaultArgs: {} }] },
      } as never)
      edit(id)
    })
    await turn('hidden', 30_000)
    expect(page()).toBe(before)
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
