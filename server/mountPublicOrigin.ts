import { createHash } from 'node:crypto'
import { getDomain } from 'tldts'
import { env } from './env.ts'
import { mountTicketScope } from './mountTicket.ts'

function site(hostname: string): string {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return getDomain(host, { allowPrivateDomains: true }) ?? host
}

function separateMountOrigin(origin: string, viewerHost?: string): string | null {
  const publicSite = site(new URL(origin).hostname)
  const viewerUrls = [env.BETTER_AUTH_URL, ...env.TRUSTED_ORIGINS]
  if (viewerHost) viewerUrls.push('http://' + viewerHost)
  try {
    return viewerUrls.some((url) => site(new URL(url).hostname) === publicSite) ? null : origin
  } catch {
    return null
  }
}

function scopedOrigin(base: string, target: string): string {
  const url = new URL(base)
  // Keep loopback on one address. Public mount builds each get a stable app/branch host.
  if (!getDomain(url.hostname, { allowPrivateDomains: true })) return base
  const key = createHash('sha256').update(mountTicketScope(target)).digest('hex').slice(0, 32)
  url.hostname = `m-${key}.${url.hostname}`
  return url.origin
}

/** Read only Host from the request. The mount ingress must preserve that header. */
export function isMountHost(host: string | undefined, target?: string): boolean {
  const origin = env.MOUNT_PUBLIC_ORIGIN
  if (!origin || !host || !separateMountOrigin(origin)) return false
  const name = host.toLowerCase()
  if (target !== undefined) return name === new URL(scopedOrigin(origin, target)).host
  const baseHost = new URL(origin).host
  return name === baseHost || /^m-[0-9a-f]{32}\.(.+)$/.exec(name)?.[1] === baseHost
}

/** Use the configured site only when it is distinct from every known viewer site. */
export function mountOriginFor(host: string | undefined, target?: string): string | null {
  const origin = env.MOUNT_PUBLIC_ORIGIN
  if (!origin || !host || !separateMountOrigin(origin, host)) return null
  return target === undefined ? origin : scopedOrigin(origin, target)
}
