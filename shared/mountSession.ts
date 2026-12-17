/**
 * A mounted screen's interaction session as one client sees it (RC-14 prototype, mount capability `session`).
 *
 * The mount reports it with `mount:session`; the client relays it to the canvas room as `mountSession`, the server keeps the
 * latest one per frame on the sender's presence (so a late follower sees it at once) and fans it out; a client that follows the
 * sender hands it to its own mount with `host:setSession`. It is opaque here: Doop never reads it, stores it or writes it
 * anywhere but the room's memory, and it is gone when the sender leaves.
 */

/** the longest session a mount may report; mounts refuse longer ones too */
export const MAX_MOUNT_SESSION_CHARS = 4096
/** the most mount frames one presence keeps a session for; the oldest is dropped past it */
export const MAX_MOUNT_SESSIONS = 32
const MAX_FRAME_ID_CHARS = 100

export function isMountSessionFrameId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_FRAME_ID_CHARS
}

/** a session string, or `null` (the mount's initial state) */
export function isMountSession(v: unknown): v is string | null {
  return v === null || (typeof v === 'string' && v.length <= MAX_MOUNT_SESSION_CHARS)
}

/** `sessions` with `frameId` set to `session` (`null` removes it), keeping at most MAX_MOUNT_SESSIONS frames, newest last. */
export function withMountSession(
  sessions: Record<string, string> | undefined,
  frameId: string,
  session: string | null,
): Record<string, string> {
  const next = { ...sessions }
  delete next[frameId]
  if (session !== null) next[frameId] = session
  const keys = Object.keys(next)
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_MOUNT_SESSIONS))) delete next[k]
  return next
}
