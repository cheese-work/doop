import type { IncomingHttpHeaders } from 'node:http'
import { env } from './env.ts'

/**
 * True when a browser sent this request with the viewer's cookie from a page that is not Doop (RC-549): a mounted
 * page (`Origin: null`) or another site. A request with no cookie or no Origin carries no ambient authority.
 */
export function isForeignCookieRequest(headers: IncomingHttpHeaders): boolean {
  const { origin, cookie, host } = headers
  if (!cookie || origin === undefined) return false
  if ([env.BETTER_AUTH_URL, ...env.TRUSTED_ORIGINS].includes(origin)) return false
  try {
    /* the page this server itself served, under whatever name it was reached by */
    return new URL(origin).host !== host
  } catch {
    return true
  }
}
