import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { MAX_MOUNT_SESSION_CHARS } from '../shared/mountSession'
import { Client, startServer, type Server } from './harness.ts'

/**
 * The room's `mountSession` message (following a peer into a mounted screen): the server validates it, keeps the latest
 * session per frame on the sender's presence (so a late joiner sees it in `init`), relays it to everyone else, never back
 * to the sender, and drops anything malformed. View role is enough to send one.
 */

let server: Server

beforeAll(async () => {
  server = await startServer()
}, 70_000)

afterAll(() => server?.stop())

type RoomMessage = { type: string; [key: string]: unknown }
type Presence = { clientId: string; mountSessions?: Record<string, string> }

class Room {
  readonly messages: RoomMessage[] = []
  readonly clientId = `t-${Math.random()}`
  private ws: WebSocket
  private constructor(ws: WebSocket) {
    this.ws = ws
    ws.on('message', (raw) => this.messages.push(JSON.parse(String(raw)) as RoomMessage))
    ws.on('error', () => {})
  }

  static async join(canvasId: string, client?: Client): Promise<Room> {
    const ws = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: client ? { Cookie: client.header() } : {} })
    const room = new Room(ws)
    ws.on('open', () =>
      ws.send(JSON.stringify({ type: 'join', canvasId, clientId: room.clientId, name: 'n', kind: 'user' })),
    )
    await room.waitFor((m) => m.type === 'init')
    return room
  }

  get presences(): Presence[] {
    return (this.messages.find((m) => m.type === 'init')?.presences ?? []) as Presence[]
  }

  send(message: RoomMessage) {
    this.ws.send(JSON.stringify(message))
  }

  sessions(from: string): RoomMessage[] {
    return this.messages.filter((m) => m.type === 'mountSession' && m.clientId === from)
  }

  async waitFor(match: (m: RoomMessage) => boolean, ms = 4000): Promise<RoomMessage> {
    const deadline = Date.now() + ms
    for (;;) {
      const found = this.messages.find(match)
      if (found) return found
      if (Date.now() > deadline) throw new Error('timed out waiting for a room message')
      await new Promise((r) => setTimeout(r, 20))
    }
  }

  close() {
    this.ws.close()
  }
}

describe('room mountSession', () => {
  let owner: Client
  let member: Client
  let viewer: Client
  let canvasId: string

  beforeAll(async () => {
    owner = await new Client(server).signUp('mount-owner@test.dev', 'Owner')
    member = await new Client(server).signUp('mount-member@test.dev', 'Member')
    viewer = await new Client(server).signUp('mount-viewer@test.dev', 'Viewer')
    canvasId = (await (await owner.post('/api/canvases', { name: 'Follow' })).json()).id
    expect((await owner.post(`/api/canvases/${canvasId}/members`, { email: 'mount-member@test.dev' })).status).toBe(200)
    expect((await owner.patch(`/api/canvases/${canvasId}`, { linkAccess: 'view' })).status).toBe(200)
  })

  it('relays a session to the others, not the sender, and keeps the latest per frame for a late joiner', async () => {
    const a = await Room.join(canvasId, owner)
    const b = await Room.join(canvasId, member)
    a.send({ type: 'mountSession', frameId: 'f1', session: '{"open":true}' })
    a.send({ type: 'mountSession', frameId: 'f1', session: '{"open":false}' })
    a.send({ type: 'mountSession', frameId: 'f2', session: 'x' })
    await b.waitFor((m) => m.type === 'mountSession' && m.frameId === 'f2')
    expect(b.sessions(a.clientId).map((m) => [m.frameId, m.session])).toEqual([
      ['f1', '{"open":true}'],
      ['f1', '{"open":false}'],
      ['f2', 'x'],
    ])
    expect(a.sessions(a.clientId)).toEqual([])

    const late = await Room.join(canvasId, member)
    expect(late.presences.find((p) => p.clientId === a.clientId)?.mountSessions).toEqual({
      f1: '{"open":false}',
      f2: 'x',
    })

    /* null removes the frame's session: relayed as null, gone for the next joiner */
    a.send({ type: 'mountSession', frameId: 'f1', session: null })
    await b.waitFor((m) => m.type === 'mountSession' && m.frameId === 'f1' && m.session === null)
    const later = await Room.join(canvasId, member)
    expect(later.presences.find((p) => p.clientId === a.clientId)?.mountSessions).toEqual({ f2: 'x' })
    for (const r of [a, b, late, later]) r.close()
  })

  it('drops a malformed session or frame id without relaying or keeping it', async () => {
    const a = await Room.join(canvasId, owner)
    const b = await Room.join(canvasId, member)
    for (const bad of [
      { frameId: 'f1', session: 42 },
      { frameId: 'f1', session: { open: true } },
      { frameId: 'f1', session: 'x'.repeat(MAX_MOUNT_SESSION_CHARS + 1) },
      { frameId: '', session: 'x' },
      { frameId: 'f'.repeat(101), session: 'x' },
      { session: 'x' },
    ])
      a.send({ type: 'mountSession', ...bad })
    /* messages from one socket are handled in order: the valid one after them is the barrier */
    a.send({ type: 'mountSession', frameId: 'ok', session: 'fine' })
    await b.waitFor((m) => m.type === 'mountSession' && m.frameId === 'ok')
    expect(b.sessions(a.clientId).map((m) => m.frameId)).toEqual(['ok'])
    const late = await Room.join(canvasId, member)
    expect(late.presences.find((p) => p.clientId === a.clientId)?.mountSessions).toEqual({ ok: 'fine' })
    for (const r of [a, b, late]) r.close()
  })

  it('drops mount sessions sent before joining and keeps sessions sent after init', async () => {
    const clientId = `t-${Math.random()}`
    const ws = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { Cookie: owner.header() } })
    const inits: RoomMessage[] = []
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw)) as RoomMessage
      if (m.type === 'init') inits.push(m)
    })
    await new Promise((r) => ws.on('open', r))
    /* Send before join so the server always handles this while the socket is outside the room. */
    ws.send(JSON.stringify({ type: 'mountSession', frameId: 'early', session: 'lost' }))
    ws.send(JSON.stringify({ type: 'join', canvasId, clientId, name: 'n', kind: 'user' }))
    for (let i = 0; !inits.length; i++) {
      if (i > 200) throw new Error('no init')
      await new Promise((r) => setTimeout(r, 20))
    }
    ws.send(JSON.stringify({ type: 'mountSession', frameId: 'late', session: 'kept' }))
    const late = async () => {
      for (let i = 0; i < 100; i++) {
        const r = await Room.join(canvasId, member)
        const sessions = r.presences.find((p) => p.clientId === clientId)?.mountSessions
        r.close()
        if (sessions?.late) return sessions
        await new Promise((res) => setTimeout(res, 20))
      }
      throw new Error('the session sent after init was not kept')
    }
    expect(await late()).toEqual({ late: 'kept' })
    ws.close()
  })

  it('accepts one from a signed-in viewer on a view link, and relays nothing from a signed-out guest', async () => {
    const a = await Room.join(canvasId, owner)
    const v = await Room.join(canvasId, viewer)
    const init = await v.waitFor((m) => m.type === 'init')
    expect((init.canvas as { role: string }).role).toBe('view')
    const guest = await Room.join(canvasId)
    guest.send({ type: 'mountSession', frameId: 'g', session: 'from-guest' })
    v.send({ type: 'mountSession', frameId: 'v', session: 'from-viewer' })
    await a.waitFor((m) => m.type === 'mountSession' && m.clientId === v.clientId)
    /* the guest's message went first on its own socket; give it time to have been relayed, were it relayed */
    await new Promise((r) => setTimeout(r, 300))
    expect(a.messages.some((m) => m.type === 'mountSession' && m.clientId === guest.clientId)).toBe(false)
    for (const r of [a, v, guest]) r.close()
  })
})
