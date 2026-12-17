import { sendToMount } from './neutralMountBridge'
import { useStore } from './store'
import { sendWs } from './ws'

/**
 * Following a peer into their mounted screens (RC-14 prototype, mount capability `session`).
 *
 * Not following: every session a mount of ours reports goes to the room (`mountSession`), where the server keeps the latest per
 * frame on our presence. Following a peer (the avatar click that already follows their camera): each mount frame that advertises
 * `session` is handed the peer's session for that frame (`host:setSession`), on start and on every change, and again after the
 * mount reloads. Our own session is put aside when following starts and handed back when it stops, so following shows the peer's
 * state without ever becoming ours, and nothing we were shown is sent to the room. One-way: the leader never sees the follower.
 */
type Snapshot = Pick<ReturnType<typeof useStore.getState>, 'following' | 'mountFrames' | 'presences' | 'connected'>

export interface MountFollowPorts {
  toMount(frameId: string, session: string | null): void
  toRoom(frameId: string, session: string): void
}

export function createMountFollow(ports: MountFollowPorts) {
  /** our own session per frame, put aside while following (`null` = the mount's initial state, after a reload) */
  const ownSessions = new Map<string, string | null>()
  /** the leader's session last handed to each mount, so a refusal is not answered by sending it again */
  const handed = new Map<string, string>()
  /** the session last sent to the room per frame */
  const published = new Map<string, string>()
  /** what a mount still showed of the leader when we stopped: never published as ours, even before the mount takes its own back */
  const shown = new Map<string, string>()

  function stopFollowing(frames: Snapshot['mountFrames']): void {
    for (const [frameId, own] of ownSessions) {
      const showing = frames[frameId]?.session
      if (showing != null && showing !== own) shown.set(frameId, showing)
      ports.toMount(frameId, own)
    }
    ownSessions.clear()
    handed.clear()
  }

  function step(s: Snapshot, prev: Snapshot): void {
    if (
      s.following === prev.following &&
      s.mountFrames === prev.mountFrames &&
      s.presences === prev.presences &&
      s.connected === prev.connected
    )
      return
    if (!s.following && prev.following) stopFollowing(s.mountFrames)
    if (s.following && !prev.following) shown.clear()
    if (s.following && prev.following && s.following !== prev.following) handed.clear()
    /* a new connection is a new presence: the server has none of our sessions */
    if (s.connected && !prev.connected) published.clear()

    const leaderSessions = s.following ? s.presences[s.following]?.mountSessions : undefined
    for (const [frameId, st] of Object.entries(s.mountFrames)) {
      if (!st.capabilities.includes('session')) continue
      if (!s.following) {
        if (st.session === null) {
          shown.delete(frameId) // a reload: the new document's session is its own
          continue
        }
        if (shown.get(frameId) === st.session) continue
        shown.delete(frameId)
        if (s.connected && published.get(frameId) !== st.session) {
          ports.toRoom(frameId, st.session)
          published.set(frameId, st.session)
        }
        continue
      }
      /* the mount reloaded while we follow: its own session is its initial state now */
      if (prev.mountFrames[frameId]?.session != null && st.session === null && ownSessions.has(frameId)) {
        ownSessions.set(frameId, null)
        handed.delete(frameId)
      }
      if (st.session === null) continue // not reported yet: wait, so our own is known before it is replaced
      if (!ownSessions.has(frameId)) ownSessions.set(frameId, st.session)
      const want = leaderSessions?.[frameId]
      if (want !== undefined && want !== st.session && handed.get(frameId) !== want) {
        ports.toMount(frameId, want)
        handed.set(frameId, want)
      }
    }
  }

  return { step }
}

let installed = false

/** Wire the follow loop to the store, the mount windows and the room. Idempotent. */
export function installMountFollow(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  const follow = createMountFollow({
    toMount: (frameId, session) => void sendToMount(frameId, { type: 'host:setSession', session }),
    toRoom: (frameId, session) => sendWs({ type: 'mountSession', frameId, session }),
  })
  useStore.subscribe((s, prev) => follow.step(s, prev))
}
