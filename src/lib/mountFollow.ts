import { sendToMount } from './neutralMountBridge'
import { useStore } from './store'
import { sendWs } from './ws'

/**
 * Following a peer into their mounted screens (prototype, mount capability `session`).
 *
 * Not following: every session a mount of ours reports goes to the room (`mountSession`), where the server keeps the latest per
 * frame on our presence. Following a peer (the avatar click that already follows their camera): each mount frame that advertises
 * `session` is handed the peer's session for that frame (`host:setSession`), on start and on every change, and again after the
 * mount reloads. Our own session is put aside when following starts and handed back when it stops, so following shows the peer's
 * state without ever becoming ours, and nothing we were shown is sent to the room. One-way: the leader never sees the follower.
 *
 * Sessions go to the room only once the server has answered our join (`roomJoin`), and all of them again after every join: the
 * server drops what a socket sends before its join is done, and a new join is a new presence with none of our sessions.
 */
type Snapshot = Pick<ReturnType<typeof useStore.getState>, 'following' | 'mountFrames' | 'presences' | 'roomJoin'>

export interface MountFollowPorts {
  toMount(frameId: string, session: string | null): void
  toRoom(frameId: string, session: string): void
}

/** a mount's own session, put aside while following */
interface Own {
  /** what to hand back when we stop: its session, or `null` (its initial state) when it reloaded while we followed */
  handBack: string | null
  /** the session it showed as its own: `handBack`, or the first one the reloaded document reported */
  session: string | undefined
}

export function createMountFollow(ports: MountFollowPorts) {
  const ownSessions = new Map<string, Own>()
  /** the leader's session last handed to each mount, so a refusal is not answered by sending it again (reset per leader) */
  const handed = new Map<string, string>()
  /** every leader session handed to each mount document since it loaded, whoever the leader was */
  const sent = new Map<string, Set<string>>()
  /** the leader sessions handed to each mount document that it has not reported yet, in the order they were sent */
  const unseen = new Map<string, string[]>()
  /** the session last sent to the room per frame */
  const published = new Map<string, string>()
  /**
   * After we stop: the leader's sessions a mount may still report (the one it shows, and any still in flight to it), never
   * published as ours. Kept until the mount reports something else, which, in order after them, is its own again. One it
   * already reported is not among them: it comes back only as our own (RC-90: a close the leader once made).
   */
  const shown = new Map<string, Set<string>>()

  function stopFollowing(frames: Snapshot['mountFrames']): void {
    for (const [frameId, own] of ownSessions) {
      const leaders = sent.get(frameId)
      /* nothing of a leader's reached this document: what it shows is its own (its initial state, after a reload) */
      if (!leaders?.size) continue
      const showing = frames[frameId]?.session
      const hide = new Set([...(unseen.get(frameId) ?? []), ...(showing != null ? [showing] : [])])
      if (own.session !== undefined) hide.delete(own.session)
      if (hide.size) shown.set(frameId, hide)
      ports.toMount(frameId, own.handBack)
    }
    ownSessions.clear()
    handed.clear()
    sent.clear()
    unseen.clear()
  }

  function step(s: Snapshot, prev: Snapshot): void {
    if (
      s.following === prev.following &&
      s.mountFrames === prev.mountFrames &&
      s.presences === prev.presences &&
      s.roomJoin === prev.roomJoin
    )
      return
    if (!s.following && prev.following) stopFollowing(s.mountFrames)
    if (s.following && !prev.following) shown.clear()
    if (s.following && prev.following && s.following !== prev.following) handed.clear()
    /* a new join is a new presence: the server has none of our sessions */
    if (s.roomJoin !== prev.roomJoin) published.clear()

    const leaderSessions = s.following ? s.presences[s.following]?.mountSessions : undefined
    for (const [frameId, st] of Object.entries(s.mountFrames)) {
      if (!st.capabilities.includes('session')) continue
      if (!s.following) {
        if (st.session === null) {
          shown.delete(frameId) // a reload: the new document's session is its own
          continue
        }
        const hide = shown.get(frameId)
        if (hide?.has(st.session)) continue
        /* a report that is none of the leader's: the mount is back on its own */
        if (hide && st.session !== prev.mountFrames[frameId]?.session) shown.delete(frameId)
        if (s.roomJoin && published.get(frameId) !== st.session) {
          ports.toRoom(frameId, st.session)
          published.set(frameId, st.session)
        }
        continue
      }
      /* the mount reloaded while we follow: its own session is its initial state now */
      const own = ownSessions.get(frameId)
      if (prev.mountFrames[frameId]?.session != null && st.session === null && own) {
        ownSessions.set(frameId, { handBack: null, session: undefined })
        handed.delete(frameId)
        sent.delete(frameId)
        unseen.delete(frameId)
      }
      if (st.session === null) continue // not reported yet: wait, so our own is known before it is replaced
      const mine = ownSessions.get(frameId)
      if (!mine) ownSessions.set(frameId, { handBack: st.session, session: st.session })
      else if (mine.session === undefined) mine.session = st.session // nothing is handed before this first report
      /* reports come in the order sessions were handed: this one settles every session sent before it */
      const queue = unseen.get(frameId)
      const at = st.session !== prev.mountFrames[frameId]?.session ? (queue?.indexOf(st.session) ?? -1) : -1
      if (at >= 0) queue?.splice(0, at + 1)
      const want = leaderSessions?.[frameId]
      if (want !== undefined && want !== st.session && handed.get(frameId) !== want) {
        ports.toMount(frameId, want)
        handed.set(frameId, want)
        const toThis = sent.get(frameId) ?? new Set<string>()
        sent.set(frameId, toThis.add(want))
        unseen.set(frameId, [...(unseen.get(frameId) ?? []), want])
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
