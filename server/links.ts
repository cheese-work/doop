import { env } from './env.ts'
import type { ElementComment } from '../shared/types.ts'

/** The origin for links handed to people (MCP answers, email, webhooks). BETTER_AUTH_URL may be a private host
 *  that people also reach by a public one: the first https entry of TRUSTED_ORIGINS, when there is one (RC-448).
 *  Sign-in, asset URLs stored in frames and upload URLs stay on BETTER_AUTH_URL. */
export function publicLinkOrigin(authUrl: string, trusted: readonly string[]): string {
  for (const raw of trusted) {
    const url = URL.parse(raw)
    if (url?.protocol === 'https:' && !url.hostname.includes('*')) return url.origin
  }
  return authUrl
}

export const PUBLIC_ORIGIN = publicLinkOrigin(env.BETTER_AUTH_URL, env.TRUSTED_ORIGINS)

export const canvasLink = (canvasId: string) => `${PUBLIC_ORIGIN}/c/${canvasId}`

/** Stage honours ?frame= by zooming to that frame on arrival. */
export const frameLink = (canvasId: string, frameId: string) =>
  `${canvasLink(canvasId)}?frame=${encodeURIComponent(frameId)}`

/** Opens the canvas with the thread expanded: on its frame for an element
 *  comment, on its page for a canvas comment (Stage honours ?page= and flies
 *  to the pin). Always the ROOT's id (pins honour ?comment=, and only roots
 *  have pins). */
export function commentLink(comment: ElementComment): string {
  const root = comment.parentId ?? comment.id
  const page = comment.pageId ? `?page=${encodeURIComponent(comment.pageId)}&` : '?'
  const base = comment.frameId
    ? `${frameLink(comment.canvasId, comment.frameId)}&`
    : `${canvasLink(comment.canvasId)}${page}`
  return `${base}comment=${encodeURIComponent(root)}`
}

export const settingsLink = (pane: string) => `${PUBLIC_ORIGIN}/settings?pane=${pane}`
