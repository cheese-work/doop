import { createHmac, timingSafeEqual } from 'node:crypto'
import { env } from './env.ts'

/**
 * A mounted page runs on a distinct origin (RC-549), so it sends no session cookie for its own files. The ticket
 * in the path of `/api/mount-files/<ticket>/…` stands in for it: read-only, one app and branch, short-lived.
 * It is derived, never stored, and stays the same within a time bucket so the browser can reuse what it cached.
 */

/** A ticket is valid for one to two of these. */
const BUCKET_S = 6 * 3600

/**
 * What a ticket for `path` opens: `apps/<app>/<branch>/`, another mount's first segment, the files at the root,
 * or (the app index, or a name that hides a `/`) that exact path. Compared as decoded names.
 */
export function mountTicketScope(path: string): string {
  const bare = path.split('?')[0] ?? ''
  const names = bare.split('/').slice(1).map(decodeURIComponent)
  const [first = '', second = '', third = ''] = names
  const plain = (...used: string[]) => used.every((name) => !name.includes('/'))
  if (first === 'apps') {
    /* a branch may hold a slash; it is still one name */
    if (names.length > 3 && plain(second)) return JSON.stringify(['apps', second, third])
  } else if (plain(first)) {
    return JSON.stringify(names.length > 1 ? [first] : [])
  }
  return JSON.stringify(bare)
}

function sign(expires: number, scope: string) {
  return createHmac('sha256', env.BETTER_AUTH_SECRET).update(`mount-ticket\n${expires}\n${scope}`).digest('base64url')
}

/** The ticket for the mount `path` (as sent, starting with `/`) belongs to. */
export function issueMountTicket(path: string, now = Date.now()): string {
  const expires = (Math.floor(now / 1000 / BUCKET_S) + 2) * BUCKET_S
  return `${expires.toString(36)}.${sign(expires, mountTicketScope(path))}`
}

export function verifyMountTicket(ticket: string, path: string, now = Date.now()): boolean {
  const [encoded = '', signature = ''] = ticket.split('.')
  const expires = parseInt(encoded, 36)
  if (!Number.isSafeInteger(expires) || expires * 1000 <= now) return false
  const expected = Buffer.from(sign(expires, mountTicketScope(path)))
  const presented = Buffer.from(signature)
  return presented.length === expected.length && timingSafeEqual(presented, expected)
}
