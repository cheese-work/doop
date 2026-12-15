/**
 * What an agent needs to put a hosted mount on a canvas (CHE-12926): the list of published `<app> / <branch>`
 * mounts the upstream indexes, and the checks and HTML for a mount frame. The upstream is the one configured in
 * `MOUNT_UPSTREAM_URL` (CHE-12850) and the path is fixed, so a caller never chooses what is fetched. Redirects are
 * not followed.
 */
import {
  isSafeMountPath,
  mountMarkerHtml,
  mountUrlWithScreen,
  parseMountIndex,
  type MountedApp,
} from '../shared/mountApps.ts'

/** A phone viewport, the default for a mounted screen. */
export const MOUNT_FRAME_DEFAULT_SIZE = { width: 390, height: 844 } as const

export type MountedAppsResult = { kind: 'apps'; apps: MountedApp[] } | { kind: 'unavailable'; message: string }

/** `<base>/apps/index.json`, the base's trailing slashes dropped. */
export function mountIndexUrl(upstream: string): string {
  return `${upstream.trim().replace(/\/+$/, '')}/apps/index.json`
}

/** The published mounts. No upstream, a network error, a non-2xx, a redirect or a body that is not JSON is `unavailable`, never an empty list. */
export async function fetchMountedApps(options: {
  upstreamUrl: string | undefined
  fetchImpl?: typeof fetch
  timeoutMs: number
}): Promise<MountedAppsResult> {
  const upstream = options.upstreamUrl?.trim()
  if (!upstream) {
    return {
      kind: 'unavailable',
      message: 'MOUNT_UPSTREAM_URL is not set on this server, so no mounted apps can be listed.',
    }
  }
  const fetchImpl = options.fetchImpl ?? fetch
  try {
    const res = await fetchImpl(mountIndexUrl(upstream), {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs),
    })
    if (res.status >= 300 && res.status < 400) {
      return { kind: 'unavailable', message: 'the mount upstream answered with a redirect, which is not followed.' }
    }
    if (!res.ok) return { kind: 'unavailable', message: `the mount index answered HTTP ${res.status}.` }
    const body: unknown = await res.json().catch(() => undefined)
    if (body === undefined) {
      return { kind: 'unavailable', message: 'the mount index answered with a body that is not valid JSON.' }
    }
    return { kind: 'apps', apps: parseMountIndex(body) }
  } catch (e) {
    return {
      kind: 'unavailable',
      message: `the mount index could not be reached (${e instanceof Error ? e.message : String(e)}).`,
    }
  }
}

export type MountFrameHtml = { ok: true; html: string; mountUrl: string } | { ok: false; error: string }

/** The HTML for a mounted-screen frame: the mount url must be a safe same-origin `/api/mounts/…` path. */
export function mountFrameFromInput(input: { mountUrl: string; screen?: string }): MountFrameHtml {
  if (!isSafeMountPath(input.mountUrl)) {
    return {
      ok: false,
      error:
        'mountUrl must be a same-origin path under /api/mounts/ (for example /api/mounts/apps/<app>/<branch>/), with no external host, markup, quotes, spaces or .. segments. Use list_mounted_apps for valid values.',
    }
  }
  const mountUrl = mountUrlWithScreen(input.mountUrl, input.screen)
  return { ok: true, mountUrl, html: mountMarkerHtml(mountUrl) }
}
