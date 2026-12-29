import { getDomain } from 'tldts'
import { env } from './env.ts'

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

/** Read only Host from the request. The mount ingress must preserve that header. */
export function isMountHost(host: string | undefined): boolean {
  const origin = env.MOUNT_PUBLIC_ORIGIN
  return !!origin && host?.toLowerCase() === new URL(origin).host && !!separateMountOrigin(origin)
}

/** Use the configured site only when it is distinct from every known viewer site. */
export function mountOriginFor(host: string | undefined): string | null {
  const origin = env.MOUNT_PUBLIC_ORIGIN
  return origin && host ? separateMountOrigin(origin, host) : null
}
