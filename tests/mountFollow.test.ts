// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import type { Presence } from '../shared/types'
import { MAX_MOUNT_SESSION_CHARS, MAX_MOUNT_SESSIONS, isMountSession, withMountSession } from '../shared/mountSession'

vi.mock('../src/lib/api', () => ({ api: { updateFrame: vi.fn(async () => ({})) } }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { applyMountMessage, emptyMountState, parseMountMessage } = await import('../src/lib/neutralMountBridge')
const { createMountFollow } = await import('../src/lib/mountFollow')
const { useStore } = await import('../src/lib/store')

const OPEN = '{"open":true,"claimed":false}'
const CLAIMED = '{"open":true,"claimed":true}'
const CLOSED_CLAIMED = '{"open":false,"claimed":true}'
const CLOSED = '{"open":false,"claimed":false}'

type Snap = Parameters<ReturnType<typeof createMountFollow>['step']>[0]
type Frame = ReturnType<typeof emptyMountState>

function frame(session: string | null, capabilities: Frame['capabilities'] = ['session']): Frame {
  return { ...emptyMountState('/api/mounts/apps/a/b/'), ready: true, capabilities, session }
}
function peer(clientId: string, mountSessions?: Record<string, string>): Presence {
  return { clientId, name: clientId, color: '#000', kind: 'user', ...(mountSessions ? { mountSessions } : {}) }
}

/** drives the loop like the store does: each call is one store update from the previous snapshot */
function harness() {
  const toMount: [string, string | null][] = []
  const toRoom: [string, string][] = []
  const follow = createMountFollow({
    toMount: (f, s) => toMount.push([f, s]),
    toRoom: (f, s) => toRoom.push([f, s]),
  })
  let prev: Snap = { following: null, mountFrames: {}, presences: {}, roomJoin: 0 }
  const go = (patch: Partial<Snap>) => {
    const next = { ...prev, ...patch }
    follow.step(next, prev)
    prev = next
  }
  return { toMount, toRoom, go, now: () => prev }
}

describe('mount session wire', () => {
  it('parses mount:session and refuses anything that is not a bounded string', () => {
    const env = { protocol: 'doop-mount/v1', type: 'mount:session' }
    expect(parseMountMessage({ ...env, session: OPEN })).toEqual({ type: 'mount:session', session: OPEN })
    expect(parseMountMessage({ ...env, session: { open: true } })).toBeNull()
    expect(parseMountMessage({ ...env })).toBeNull()
    expect(parseMountMessage({ ...env, session: 'x'.repeat(MAX_MOUNT_SESSION_CHARS + 1) })).toBeNull()
  })

  it('keeps a session only from a mount that advertises it, and forgets it when the mount reloads', () => {
    useStore.setState({ mountFrames: { f1: frame(null, []), f2: frame(null) } })
    applyMountMessage('f1', { type: 'mount:session', session: OPEN })
    applyMountMessage('f2', { type: 'mount:session', session: OPEN })
    expect(useStore.getState().mountFrames.f1?.session).toBeNull()
    expect(useStore.getState().mountFrames.f2?.session).toBe(OPEN)
    applyMountMessage('f2', {
      type: 'mount:ready',
      preview: 'x',
      viewport: { width: 1, height: 1 },
      capabilities: ['session'],
    })
    expect(useStore.getState().mountFrames.f2?.session).toBeNull()
  })

  it('bounds what one presence keeps and validates the room payload', () => {
    let sessions: Record<string, string> = {}
    for (let i = 0; i < MAX_MOUNT_SESSIONS + 5; i++) sessions = withMountSession(sessions, `f${i}`, OPEN)
    expect(Object.keys(sessions)).toHaveLength(MAX_MOUNT_SESSIONS)
    expect(sessions.f0).toBeUndefined()
    expect(withMountSession(sessions, `f${MAX_MOUNT_SESSIONS + 4}`, null)[`f${MAX_MOUNT_SESSIONS + 4}`]).toBeUndefined()
    expect(isMountSession(null)).toBe(true)
    expect(isMountSession(42)).toBe(false)
  })

  it('stores a peer session on its presence, and only for a peer in the room', () => {
    useStore.setState({ presences: { a: peer('a') } })
    useStore.getState().setPeerMountSession('a', 'f1', CLAIMED)
    useStore.getState().setPeerMountSession('ghost', 'f1', CLAIMED)
    expect(useStore.getState().presences.a?.mountSessions).toEqual({ f1: CLAIMED })
    expect(useStore.getState().presences.ghost).toBeUndefined()
  })
})

describe('following a peer into a mount', () => {
  it('publishes our own sessions, once per change, only once the room has our join and not while following', () => {
    const h = harness()
    h.go({ mountFrames: { f1: frame(OPEN) } })
    expect(h.toRoom).toEqual([])
    h.go({ roomJoin: 1 })
    h.go({ mountFrames: { f1: frame(OPEN) } })
    h.go({ mountFrames: { f1: frame(CLAIMED), f2: frame(OPEN, []) } })
    expect(h.toRoom).toEqual([
      ['f1', OPEN],
      ['f1', CLAIMED],
    ])
    /* a reconnect (or coming back to the canvas) is a new presence: nothing until its join is answered, then publish again */
    h.go({ roomJoin: 0 })
    expect(h.toRoom).toHaveLength(2)
    h.go({ roomJoin: 2 })
    expect(h.toRoom.at(-1)).toEqual(['f1', CLAIMED])
    expect(h.toRoom).toHaveLength(3)
  })

  it('shows the leader its claim, close and reopen, and hands our own session back when we stop', () => {
    const h = harness()
    h.go({ roomJoin: 1, presences: { a: peer('a', { f1: OPEN }) }, mountFrames: { f1: frame(OPEN) } })
    h.toRoom.length = 0
    h.go({ following: 'a' })
    expect(h.toMount).toEqual([]) // same session already: nothing to hand
    for (const s of [CLAIMED, CLOSED_CLAIMED, CLAIMED]) {
      h.go({ presences: { a: peer('a', { f1: s }) } })
      expect(h.toMount.at(-1)).toEqual(['f1', s])
      h.go({ mountFrames: { f1: frame(s) } }) // the mount reports what it was handed
    }
    expect(h.toRoom).toEqual([]) // nothing we were shown reaches the room
    h.go({ following: null })
    expect(h.toMount.at(-1)).toEqual(['f1', OPEN])
    h.go({ mountFrames: { f1: frame(OPEN) } })
    expect(h.toRoom).toEqual([]) // our own session is what the room already has
  })

  it('stops syncing once we stop following', () => {
    const h = harness()
    h.go({
      roomJoin: 1,
      presences: { a: peer('a', { f1: OPEN }) },
      mountFrames: { f1: frame(OPEN) },
      following: 'a',
    })
    h.go({ following: null })
    const sent = h.toMount.length
    h.go({ presences: { a: peer('a', { f1: CLAIMED }) } })
    expect(h.toMount).toHaveLength(sent)
  })

  it('keeps an independent session separate: following never changes what we publish, and stopping restores it', () => {
    const h = harness()
    h.go({ roomJoin: 1, presences: { a: peer('a', { f1: CLAIMED }) }, mountFrames: { f1: frame(CLOSED) } })
    expect(h.toRoom).toEqual([['f1', CLOSED]])
    h.go({ following: 'a' })
    expect(h.toMount).toEqual([['f1', CLAIMED]])
    h.go({ mountFrames: { f1: frame(CLAIMED) } })
    h.go({ following: null })
    expect(h.toMount.at(-1)).toEqual(['f1', CLOSED])
    expect(h.toRoom).toEqual([['f1', CLOSED]])
  })

  it('does not hand the same session twice when the mount refuses it', () => {
    const h = harness()
    h.go({
      roomJoin: 1,
      presences: { a: peer('a', { f1: 'garbage' }) },
      mountFrames: { f1: frame(OPEN) },
      following: 'a',
    })
    h.go({ mountFrames: { f1: frame(OPEN) } }) // refused: the mount answers with its current session
    expect(h.toMount).toEqual([['f1', 'garbage']])
  })

  it('re-applies the leader after our mount reloads, and restores the initial state after a reload', () => {
    const h = harness()
    h.go({
      roomJoin: 1,
      presences: { a: peer('a', { f1: CLAIMED }) },
      mountFrames: { f1: frame(CLOSED) },
      following: 'a',
    })
    h.go({ mountFrames: { f1: frame(CLAIMED) } })
    h.go({ mountFrames: { f1: frame(null) } }) // mount:ready of a new build
    h.go({ mountFrames: { f1: frame(OPEN) } }) // the new document reports its initial session
    expect(h.toMount.at(-1)).toEqual(['f1', CLAIMED])
    h.go({ following: null })
    expect(h.toMount.at(-1)).toEqual(['f1', null])
  })

  it('switching leaders keeps our own session aside and shows the new leader', () => {
    const h = harness()
    h.go({
      roomJoin: 1,
      presences: { a: peer('a', { f1: CLAIMED }), c: peer('c', { f1: CLOSED }) },
      mountFrames: { f1: frame(OPEN) },
      following: 'a',
    })
    h.go({ mountFrames: { f1: frame(CLAIMED) } })
    h.go({ following: 'c' })
    expect(h.toMount.at(-1)).toEqual(['f1', CLOSED])
    h.go({ mountFrames: { f1: frame(CLOSED) }, following: null })
    expect(h.toMount.at(-1)).toEqual(['f1', OPEN])
  })
  it('never publishes a leader session still in flight to the mount when we stop', () => {
    const h = harness()
    h.go({ roomJoin: 1, presences: { a: peer('a', { f1: OPEN }) }, mountFrames: { f1: frame(OPEN) } })
    h.go({ following: 'a' })
    h.go({ presences: { a: peer('a', { f1: CLAIMED }) } })
    expect(h.toMount.at(-1)).toEqual(['f1', CLAIMED]) // in flight: the mount still shows OPEN
    h.go({ following: null })
    expect(h.toMount.at(-1)).toEqual(['f1', OPEN])
    h.go({ mountFrames: { f1: frame(CLAIMED) } }) // the mount applies the leader's session first...
    h.go({ mountFrames: { f1: frame(OPEN) } }) // ...then ours
    expect(h.toRoom).toEqual([['f1', OPEN]])
    /* back on its own: our next change is ours, even one the leader once had */
    h.go({ mountFrames: { f1: frame(CLAIMED) } })
    expect(h.toRoom).toEqual([
      ['f1', OPEN],
      ['f1', CLAIMED],
    ])
  })

  it('publishes our own close after we stop, though the leader once had it, so whoever follows us sees it (RC-90)', () => {
    const h = harness()
    h.go({ roomJoin: 1, presences: { a: peer('a', { f1: OPEN }) }, mountFrames: { f1: frame(OPEN) } })
    h.go({ following: 'a' })
    for (const s of [CLOSED, OPEN]) {
      h.go({ presences: { a: peer('a', { f1: s }) } }) // the leader closes, then reopens without claiming
      h.go({ mountFrames: { f1: frame(s) } })
    }
    h.go({ following: null })
    expect(h.toMount.at(-1)).toEqual(['f1', OPEN]) // our own is what the mount shows already: it reports nothing
    h.go({ mountFrames: { f1: frame(CLOSED) } }) // we close it ourselves
    expect(h.toRoom).toEqual([
      ['f1', OPEN],
      ['f1', CLOSED],
    ])
  })

  it('publishes the fresh initial state of a mount that reloaded while we followed, when nothing was handed to it', () => {
    const h = harness()
    h.go({ roomJoin: 1, presences: { a: peer('a', { f1: OPEN }) }, mountFrames: { f1: frame(CLAIMED) } })
    expect(h.toRoom).toEqual([['f1', CLAIMED]])
    h.go({ following: 'a' })
    h.go({ mountFrames: { f1: frame(OPEN) } })
    h.go({ mountFrames: { f1: frame(null) } }) // reload while following
    h.go({ mountFrames: { f1: frame(OPEN) } }) // boots at OPEN: already the leader's, nothing handed
    const handed = h.toMount.length
    h.go({ following: null })
    expect(h.toMount).toHaveLength(handed) // nothing to restore: it shows its own initial state
    expect(h.toRoom.at(-1)).toEqual(['f1', OPEN])
  })

  it('after a reload while following, hides what the leader showed but publishes the initial state once it is back', () => {
    const h = harness()
    h.go({ roomJoin: 1, presences: { a: peer('a', { f1: CLAIMED }) }, mountFrames: { f1: frame(CLOSED) } })
    h.go({ following: 'a' })
    h.go({ mountFrames: { f1: frame(null) } })
    h.go({ mountFrames: { f1: frame(OPEN) } }) // initial state of the new document
    h.go({ mountFrames: { f1: frame(CLAIMED) } }) // the leader's, handed after the reload
    h.go({ following: null })
    expect(h.toMount.at(-1)).toEqual(['f1', null])
    expect(h.toRoom).toEqual([['f1', CLOSED]])
    h.go({ mountFrames: { f1: frame(OPEN) } })
    expect(h.toRoom.at(-1)).toEqual(['f1', OPEN])
  })
})
