/**
 * What an agent needs to put a hosted mount on a canvas (CHE-12926): the list of published `<app> / <branch>`
 * mounts the upstream indexes, and the checks and HTML for a mount frame. The upstream is the one configured in
 * `MOUNT_UPSTREAM_URL` (CHE-12850) and the path is fixed, so a caller never chooses what is fetched. Redirects are
 * not followed.
 */
import {
  MOUNT_PATH_PREFIX,
  detectMountUrl,
  isSafeMountPath,
  mountMarkerHtml,
  mountUrlWithScreen,
  parseMountIndex,
  parseScreens,
  parseStaticMountTarget,
  withBuildScreens,
  type MountedApp,
} from '../shared/mountApps.ts'

import { mountRef } from '../shared/mountSwitch.ts'
import { parseMountViews } from '../shared/mountViews.ts'
import type { Frame } from '../shared/types.ts'
import { WriteRefusedError } from './writeRefusal.ts'
import { evaluateMountLint } from '../shared/mountLint.ts'

/** A phone viewport, the default for a mounted screen. */
export const MOUNT_FRAME_DEFAULT_SIZE = { width: 390, height: 844 } as const

export type MountedAppsResult = { kind: 'apps'; apps: MountedApp[] } | { kind: 'unavailable'; message: string }

/** `<base>/apps/index.json`, the base's trailing slashes dropped. */
function mountIndexUrl(upstream: string): string {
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
    const apps = await withBuildScreens(parseMountIndex(body), async (app) => {
      const meta = await fetchImpl(mountFileUrl(upstream, app.mountUrl, 'meta.json'), {
        headers: { Accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(options.timeoutMs),
      })
      return meta.ok ? meta.json() : undefined
    })
    return { kind: 'apps', apps }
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

/** The `screen` the final mount url asks for, decoded; undefined when it has none. */
function screenOf(mountUrl: string): string | undefined {
  const query = mountUrl.split('#', 1)[0]!.split('?')[1] ?? ''
  for (const part of query.split('&')) {
    if (!part.startsWith('screen=')) continue
    try {
      return decodeURIComponent(part.slice('screen='.length))
    } catch {
      return part.slice('screen='.length)
    }
  }
  return undefined
}

/** Legacy builds register a locale as a suffix on the state name (for example Cart_de). */
function legacyBase(screen: string): string {
  return screen.replace(/_[a-z]{2}(?:-[a-z0-9]{2,8})*$/, '')
}

function mountIdentity(url: string) {
  const parsed = new URL(url, 'http://doop.invalid')
  return {
    path: decodeURIComponent(parsed.pathname).replace(/\/$/, ''),
    screen: parsed.searchParams.get('screen')?.trim() ?? '',
    view: parsed.searchParams.get('view'),
  }
}

function frameMount(html: string) {
  const url = detectMountUrl(html) ?? mountRef(html)?.url
  return isSafeMountPath(url) ? mountIdentity(url) : undefined
}

export function refuseSecondMountVariant(
  frames: Frame[],
  target: { id?: string; html: string; width: number; height: number },
) {
  const wanted = frameMount(target.html)
  if (!wanted) return
  const other = frames.find((frame) => {
    if (frame.id === target.id) return false
    const mounted = frameMount(frame.html)
    return (
      mounted?.path === wanted.path &&
      legacyBase(mounted.screen) === legacyBase(wanted.screen) &&
      (mounted.screen !== wanted.screen ||
        mounted.view !== wanted.view ||
        frame.width !== target.width ||
        frame.height !== target.height)
    )
  })
  if (other) {
    throw new WriteRefusedError(
      `Frame “${other.name}” (${other.id}) already shows this screen state. Use the Preview variants menu to change size or language.`,
    )
  }
}

export function mountCoverage(frames: Frame[], url: string, build: PublishedMount) {
  const wanted = mountIdentity(url)
  const shown = frames.flatMap((frame) => {
    const mounted = frameMount(frame.html)
    return mounted?.path === wanted.path ? [mounted.screen] : []
  })
  const buildScreens = new Set(build.screens)
  const stateOf = (screen: string) => (buildScreens.has(legacyBase(screen)) ? legacyBase(screen) : screen)
  const shownStates = new Set(shown.map(stateOf))
  const statesWithoutFrames = [...new Set(build.screens.map(stateOf))].filter((state) => !shownStates.has(state))
  const variantsWithoutFrames = statesWithoutFrames.map((screen) => ({ screen, views: build.views }))
  // A legacy preview is individually registered and cannot be switched to in the page menu.
  const legacyVariantsWithoutFrames = build.screens.filter(
    (screen) => stateOf(screen) !== screen && !shown.includes(screen),
  )
  return { statesWithoutFrames, views: build.views, variantsWithoutFrames, legacyVariantsWithoutFrames }
}

/**
 * One of the files published beside a mount; undefined when the host cannot say. `source.json` (branch and source
 * paths) is for the server alone: the mount proxy refuses it to clients.
 */
export async function readMountFile(
  options: ProbeOptions,
  mountUrl: string,
  file: 'meta.json' | 'source.json',
): Promise<unknown> {
  const upstream = options.upstreamUrl?.trim()
  if (!upstream || !isSafeMountPath(mountUrl)) return undefined
  try {
    const res = await (options.fetchImpl ?? fetch)(mountFileUrl(upstream, mountUrl, file), {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs),
    })
    return res.ok ? await res.json() : undefined
  } catch {
    return undefined
  }
}

/** `<upstream>/<mount path>/<file>`: what the upstream publishes beside every built mount. */
function mountFileUrl(upstream: string, mountUrl: string, file: string): string {
  const path = (mountUrl.split(/[?#]/, 1)[0] ?? '').slice(MOUNT_PATH_PREFIX.length).replace(/\/+$/, '')
  return `${upstream.trim().replace(/\/+$/, '')}${path ? `/${path}` : ''}/${file}`
}

/** Reads only the screen PNG beside its mount, without following redirects or buffering an unbounded body. */
export async function readMountSnapshot(
  options: ProbeOptions,
  mountUrl: string,
  maxBytes: number,
): Promise<{ png: Buffer } | { failure: string }> {
  if (!options.upstreamUrl || !isSafeMountPath(mountUrl)) return { failure: 'mount unavailable' }
  const target = parseStaticMountTarget(mountUrl)
  if (!target) return { failure: 'screen path' }

  const signal = AbortSignal.timeout(options.timeoutMs)
  let step = 'fetch'
  try {
    const response = await (options.fetchImpl ?? fetch)(
      mountFileUrl(options.upstreamUrl, target.dir, `snapshots/${target.key}.png`),
      { headers: { Accept: 'image/png' }, redirect: 'manual', signal },
    )
    const { body } = response
    let failure: string | undefined
    if (response.status !== 200) failure = `HTTP status ${response.status}`
    else if (response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'image/png')
      failure = 'content type'
    else if (Number(response.headers.get('content-length')) > maxBytes) failure = 'size limit'
    if (failure) {
      await body?.cancel().catch(() => {})
      return { failure }
    }
    if (!body) return { failure: 'missing response body' }

    step = 'response body'
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of body) {
      size += chunk.byteLength
      if (size > maxBytes) return { failure: 'size limit' }
      chunks.push(chunk)
    }
    return { png: Buffer.concat(chunks, size) }
  } catch {
    // Fetch and stream errors can contain upstream URLs; report only the failed step.
    return { failure: `${step} ${signal.aborted ? 'timeout' : 'failed'}` }
  }
}

const MOUNT_LINT_MAX_BYTES = 2_000_000

async function readMountLintJson(url: string, fetchImpl: typeof fetch, signal: AbortSignal) {
  const response = await fetchImpl(url, { headers: { Accept: 'application/json' }, redirect: 'manual', signal })
  const { body } = response
  if (response.status !== 200 || Number(response.headers.get('content-length')) > MOUNT_LINT_MAX_BYTES) {
    await body?.cancel().catch(() => {})
    return { failure: response.status === 200 ? 'size limit' : `HTTP status ${response.status}` } as const
  }
  if (!body) return { failure: 'missing response body' } as const

  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of body) {
    size += chunk.byteLength
    if (size > MOUNT_LINT_MAX_BYTES) return { failure: 'size limit' } as const
    chunks.push(chunk)
  }
  try {
    const json: unknown = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
    return { json } as const
  } catch {
    return { failure: 'invalid JSON' } as const
  }
}

/** Read the internal check result for the screen, via the configured upstream only. */
export async function readMountLint(options: ProbeOptions, mountUrl: string, signal: AbortSignal) {
  const notChecked = (reason: string) => ({
    status: 'NOT-RUN' as const,
    reason: `not checked: ${reason}`,
    findings: [],
  })
  const upstream = options.upstreamUrl?.trim()
  if (!upstream || !isSafeMountPath(mountUrl)) return notChecked('mount unavailable')
  const { pathname, searchParams } = new URL(mountUrl, 'http://localhost')
  const isHtml = pathname.endsWith('.html')
  const dir = isHtml ? pathname.slice(0, pathname.lastIndexOf('/') + 1) : pathname
  const screen =
    searchParams.get('screen') ||
    searchParams.get('preview') ||
    (isHtml ? pathname.slice(pathname.lastIndexOf('/') + 1, -5) : '')
  if (!screen || searchParams.get('component') || searchParams.has('view')) {
    return notChecked('mount screen unavailable')
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)])
  try {
    const metadata = await readMountLintJson(mountFileUrl(upstream, dir, 'meta.json'), fetchImpl, fetchSignal)
    if ('failure' in metadata) return notChecked(`meta.json: ${metadata.failure}`)
    const lint = await readMountLintJson(mountFileUrl(upstream, dir, 'lint.json'), fetchImpl, fetchSignal)
    if ('failure' in lint) return notChecked(`lint.json: ${lint.failure}`)
    return evaluateMountLint(metadata.json, screen, lint.json)
  } catch {
    return notChecked(fetchSignal.aborted ? 'mount check timed out or was cancelled' : 'mount check read failed')
  }
}

const LIST_LIMIT = 20

type ProbeOptions = { upstreamUrl: string | undefined; fetchImpl?: typeof fetch; timeoutMs: number }

/** Which mounts (and their screens) are published, as a line an agent can act on. */
async function publishedSummary(options: ProbeOptions): Promise<string> {
  const listed = await fetchMountedApps(options)
  if (listed.kind === 'unavailable')
    return `Published mounts could not be listed (${listed.message}) Call list_mounted_apps to retry.`
  if (listed.apps.length === 0) return 'Nothing is published on the mount host yet.'
  const shown = listed.apps.slice(0, LIST_LIMIT).map((a) => {
    const screens = a.screens.length ? ` screens: ${a.screens.join(', ')}` : ''
    return `${a.mountUrl}${screens}`
  })
  const more =
    listed.apps.length > LIST_LIMIT ? ` (+${listed.apps.length - LIST_LIMIT} more; use list_mounted_apps)` : ''
  return `Published mounts: ${shown.join(' | ')}${more}`
}

/**
 * Fail-closed check before a mount frame is written (CHE-13350): the mount's `meta.json` must answer 200 on the
 * upstream, and when `screen` is asked for and the mount lists its screens, it must be one of them. A mount that
 * is not published (404), an upstream that cannot be reached or one that is not configured is an error that names
 * what is published, so the canvas never gets a frame that shows `{"error":"not_found"}`.
 */
type PublishedMount = { screens: string[]; views: string[] }

export async function verifyMountPublished(
  options: ProbeOptions,
  mountUrl: string,
): Promise<({ ok: true } & PublishedMount) | { ok: false; error: string }> {
  const upstream = options.upstreamUrl?.trim()
  const path = mountUrl.split(/[?#]/, 1)[0]
  if (!upstream) {
    return {
      ok: false,
      error:
        'MOUNT_UPSTREAM_URL is not set on this server, so it cannot check that the mount is published; no frame was written.',
    }
  }
  const fetchImpl = options.fetchImpl ?? fetch
  let status: number
  let body: unknown
  try {
    const res = await fetchImpl(mountFileUrl(upstream, mountUrl, 'meta.json'), {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs),
    })
    status = res.status
    body = res.ok ? await res.json().catch(() => undefined) : undefined
  } catch (e) {
    return {
      ok: false,
      error: `${path} could not be checked: the mount host could not be reached (${e instanceof Error ? e.message : String(e)}). No frame was written. ${await publishedSummary(options)}`,
    }
  }
  if (status !== 200) {
    return {
      ok: false,
      error: `${path} is not published (the mount host answered HTTP ${status}), so no frame was written: it would show an error instead of the screen. ${await publishedSummary(options)}`,
    }
  }
  const screen = screenOf(mountUrl)?.trim()
  const screens = parseScreens((body as { screens?: unknown } | undefined)?.screens)
  if (screen && screens.length > 0 && !screens.includes(screen)) {
    const near = screens.find((s) => s.toLowerCase() === screen.toLowerCase())
    return {
      ok: false,
      error: `${path} has no screen "${screen}"${near ? ` (did you mean "${near}"?)` : ''}, so no frame was written. Its screens: ${screens.join(', ')}. ${await publishedSummary(options)}`,
    }
  }
  const views = parseMountViews((body as { views?: unknown } | undefined)?.views).map((view) => view.id)
  return { ok: true, screens, views }
}
