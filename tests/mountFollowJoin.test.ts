// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Canvas } from '../shared/types'

vi.mock('../src/lib/api', () => ({ api: { updateFrame: vi.fn(async () => ({})) } }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

/**
 * The page's own socket and the follow loop together: a mount's session goes to the room only after the server answered the
 * join (`init`), since the server drops what a socket sends before its join is done, and again after every new join (a
 * reconnect, or coming back to the canvas in the same page).
 */
class FakeSocket {
  static readonly OPEN = 1
  static all: FakeSocket[] = []
  readyState = 0
  readonly sent: { type: string; [key: string]: unknown }[] = []
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  onclose: ((ev: { code: number }) => void) | null = null
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeSocket.all.push(this)
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw) as { type: string })
  }
  close() {
    this.readyState = 3
    queueMicrotask(() => this.onclose?.({ code: 1000 }))
  }
  open() {
    this.readyState = FakeSocket.OPEN
    this.onopen?.()
  }
  receive(msg: object) {
    this.onmessage?.({ data: JSON.stringify(msg) })
  }
  sessions() {
    return this.sent.filter((m) => m.type === 'mountSession').map((m) => [m.frameId, m.session])
  }
}

const realSocket = globalThis.WebSocket
beforeAll(() => {
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket
})
afterAll(() => {
  globalThis.WebSocket = realSocket
})

const { connect, disconnect } = await import('../src/lib/ws')
const { installMountFollow } = await import('../src/lib/mountFollow')
const { emptyMountState } = await import('../src/lib/neutralMountBridge')
const { useStore } = await import('../src/lib/store')

const canvas = { id: 'c1', name: 'c', frames: [], pages: [{ id: 'p1', name: 'Page 1' }] } as unknown as Canvas
const init = {
  type: 'init',
  canvas,
  presences: [],
  activity: [],
  tasks: [],
  feedback: [],
  comments: [],
  decisions: [],
  proposals: [],
  selfColor: '#000',
  serverBuild: 'dev',
}
const mount = (session: string) => ({
  f1: { ...emptyMountState('/api/mounts/apps/a/b/'), ready: true, capabilities: ['session' as const], session },
})

describe('mount sessions and the room join', () => {
  it('waits for init before publishing, and publishes again after a reconnect and after coming back', async () => {
    installMountFollow()
    connect('c1')
    const first = FakeSocket.all.at(-1)!
    first.open()
    first.receive(init)
    useStore.setState({ mountFrames: mount('A') })
    expect(first.sessions()).toEqual([['f1', 'A']])

    /* the connection drops: the next socket says nothing about the mount until its join is answered */
    first.close()
    await new Promise((r) => setTimeout(r, 0))
    expect(useStore.getState().roomJoin).toBe(0)
    await new Promise((r) => setTimeout(r, 1300)) // ws.ts retries after 1.2 s
    const second = FakeSocket.all.at(-1)!
    expect(second).not.toBe(first)
    second.open()
    expect(second.sent.map((m) => m.type)).toEqual(['join'])
    second.receive(init)
    expect(second.sessions()).toEqual([['f1', 'A']])

    /* leaving the canvas and coming back in the same page is a new join too */
    disconnect()
    expect(useStore.getState().roomJoin).toBe(0)
    connect('c1')
    const third = FakeSocket.all.at(-1)!
    third.open()
    expect(third.sessions()).toEqual([])
    third.receive(init)
    expect(third.sessions()).toEqual([['f1', 'A']])
    disconnect()
  })
})
