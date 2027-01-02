/**
 * Published mounts, shared by the canvas picker and the MCP tools (CHE-12926): the index the mount upstream
 * publishes (`/api/mounts/apps/index.json`), the same-origin mount paths a frame may point at, and the marker
 * document a mounted-screen frame carries.
 */

/** The `<meta name>` a frame's HTML uses to declare its mount; `detectMountUrl` reads it back. */
export const MOUNT_META_NAME = 'doop-extension-mount'

/** The generated name plus the one the upstream's publisher snippet uses; both are read with the same validation. */
const MOUNT_META_NAMES = [MOUNT_META_NAME, 'doop-mount']

/** The mount URL a frame's HTML declares, or null. Only http(s) URLs and Doop's own same-origin `/api/mounts/` proxy count. */
export function detectMountUrl(html: string | undefined | null): string | null {
  if (!html || !MOUNT_META_NAMES.some((n) => html.includes(n))) return null
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const name = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)
    if (!MOUNT_META_NAMES.includes(name?.[1] ?? name?.[2] ?? '')) continue
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)
    const url = (content?.[1] ?? content?.[2] ?? '').trim()
    if (/^https?:\/\/[^\s"'<>]+$/i.test(url)) return url
    /* the same-origin proxy: no dot segments, so it cannot climb out of /api/mounts/ onto Doop's own API */
    if (
      /^\/api\/mounts\/[^\s"'<>\\]+$/i.test(url) &&
      !/(?:^|[/=?&#])(?:\.|%2e){1,2}(?:[/?#]|$)/i.test(url.split('?')[0]!)
    )
      return url
  }
  return null
}

export const MOUNT_PATH_PREFIX = '/api/mounts/'

/** Where the proxied upstream lists what it has published. */
export const MOUNT_INDEX_PATH = '/api/mounts/apps/index.json'

export interface MountedApp {
  app: string
  branch: string
  /** a same-origin `/api/mounts/…` path */
  mountUrl: string
  /** when the branch was last published, as the index reported it; null when it did not say */
  updatedAt: string | null
  /** the screen names registered in the published build (CHE-13350); [] when neither the index nor the build said */
  screens: string[]
  /** the commit the build was made from, when the publisher recorded it */
  sha?: string
}

const SAFE_CHARS = /^[A-Za-z0-9\-._~!$&()*+,;=:@%/?#]+$/

/**
 * A root-relative `/api/mounts/…` path that is safe to put in a frame: only URL characters (no quote, angle
 * bracket, backslash, whitespace or control character), no `.`/`..`/empty segments even once decoded, no
 * double encoding and no `://`. Anything else (an external URL, `javascript:`, markup) is refused.
 */
export function isSafeMountPath(path: unknown): path is string {
  if (typeof path !== 'string' || !path.startsWith(MOUNT_PATH_PREFIX) || !SAFE_CHARS.test(path)) return false
  const pathOnly = path.split(/[?#]/, 1)[0] ?? ''
  let decoded: string
  try {
    decoded = decodeURIComponent(pathOnly)
  } catch {
    return false
  }
  if (decoded.includes('%') || decoded.includes('://') || decoded.includes('\\')) return false
  const segments = decoded.split('/').slice(1)
  return !segments.some((s, i) => s === '.' || s === '..' || (s === '' && i < segments.length - 1))
}

/** `encodeURIComponent`, plus the marks it leaves bare (`!'()*`), so the result is safe inside a quoted attribute. */
function encodeStrict(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

/** `/api/mounts/apps/<app>/<branch>/`, each name one encoded path segment. */
export function mountAppUrl(app: string, branch: string): string {
  return `${MOUNT_PATH_PREFIX}apps/${encodeStrict(app)}/${encodeStrict(branch)}/`
}

/** The mount url with `screen` set (any `screen` already there is replaced); unchanged without a screen. */
export function mountUrlWithScreen(mountUrl: string, screen: string | undefined): string {
  const wanted = screen?.trim()
  if (!wanted) return mountUrl
  const hashAt = mountUrl.indexOf('#')
  const hash = hashAt === -1 ? '' : mountUrl.slice(hashAt)
  const noHash = hashAt === -1 ? mountUrl : mountUrl.slice(0, hashAt)
  const queryAt = noHash.indexOf('?')
  const base = queryAt === -1 ? noHash : noHash.slice(0, queryAt)
  const params = (queryAt === -1 ? '' : noHash.slice(queryAt + 1)).split('&').filter(Boolean)
  const next = 'screen=' + encodeStrict(wanted)
  const at = params.findIndex((p) => /^screen(=|$)/.test(p))
  if (at === -1) params.push(next)
  else params[at] = next
  return `${base}?${params.join('&')}${hash}`
}

/**
 * The HTML of a frame that mounts `mountUrl`. The `<meta>` is what the canvas reads (`detectMountUrl`); the
 * `<!-- doop-mount … -->` comment states the same url for a person reading the source. Refuses anything but a
 * safe same-origin mount path, which cannot hold `<`, `>` or a quote, so neither can close the comment or the attribute.
 */
export function mountMarkerHtml(mountUrl: string): string {
  if (!isSafeMountPath(mountUrl)) throw new Error(`not a safe /api/mounts/… path: ${JSON.stringify(mountUrl)}`)
  return `<!doctype html><!-- doop-mount url="${mountUrl}" --><html><head><meta name="${MOUNT_META_NAME}" content="${mountUrl}"></head><body></body></html>`
}

function nonEmpty(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

/** The distinct, non-empty screen names of a `screens` array; anything else is none. */
export function parseScreens(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const s of raw) {
    const name = nonEmpty(s)
    if (name && !out.includes(name)) out.push(name)
  }
  return out
}

function entry(app: unknown, branch: unknown, raw: Record<string, unknown>): MountedApp | null {
  const a = nonEmpty(app)
  const b = nonEmpty(branch)
  if (!a || !b) return null
  const given = typeof raw.mountUrl === 'string' ? raw.mountUrl.trim() : ''
  const meta = isObj(raw.meta) ? raw.meta : {}
  const sha = nonEmpty(meta.sha ?? raw.sha)
  return {
    app: a,
    branch: b,
    mountUrl: isSafeMountPath(given) ? given : mountAppUrl(a, b),
    updatedAt: nonEmpty(raw.updatedAt),
    screens: parseScreens(raw.screens ?? meta.screens),
    ...(sha && { sha }),
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * The published `{ app, branch, mountUrl, updatedAt }` entries of the upstream's `apps/index.json`. The index is read
 * tolerantly: a flat list of `{ app, branch }`, `{ apps: [{ app, branches: [...] }] }`, `{ apps: { app: { branch } } }` or the live
 * server's `{ generatedAt, mounts: [{ id, app, branch, mountUrl, updatedAt, meta }] }`.
 * Malformed entries are skipped; anything that is not an index is an empty list. A `mountUrl` the index carries is
 * kept only when it is a safe mount path.
 */
export function parseMountIndex(raw: unknown): MountedApp[] {
  const out: MountedApp[] = []
  const add = (m: MountedApp | null) => {
    if (m) out.push(m)
  }
  const flat = (list: unknown[]) => {
    for (const item of list) {
      if (!isObj(item)) continue
      if (Array.isArray(item.branches)) {
        for (const b of item.branches) {
          if (typeof b === 'string') add(entry(item.app, b, {}))
          else if (isObj(b)) add(entry(item.app, b.branch ?? b.name, b))
        }
      } else add(entry(item.app, item.branch, item))
    }
  }
  if (Array.isArray(raw)) flat(raw)
  else if (isObj(raw)) {
    const apps = raw.apps ?? raw.entries ?? raw.mounts
    if (Array.isArray(apps)) flat(apps)
    else if (isObj(apps)) {
      for (const [app, branches] of Object.entries(apps)) {
        if (!isObj(branches)) continue
        for (const [branch, info] of Object.entries(branches)) add(entry(app, branch, isObj(info) ? info : {}))
      }
    }
  }
  return out
}

/**
 * The live index leaves `screens` out, so a build it lists without any is asked for its own `meta.json`
 * (`readMeta`). A build that cannot be read keeps its entry.
 */
// ponytail: one request per build without screens; drop when the publisher writes them into index.json
export function withBuildScreens(
  apps: MountedApp[],
  readMeta: (app: MountedApp) => Promise<unknown>,
): Promise<MountedApp[]> {
  return Promise.all(
    apps.map(async (app) => {
      if (app.screens.length || !isSafeMountPath(app.mountUrl)) return app
      const meta = await readMeta(app).catch(() => undefined)
      if (!isObj(meta)) return app
      const sha = app.sha ?? nonEmpty(meta.sha)
      return { ...app, screens: parseScreens(meta.screens), ...(sha && { sha }) }
    }),
  )
}

/* ---- build state (RC-503): the builder writes one status.json per repository branch on the mount host ---- */

export type BuildState = 'queued' | 'building' | 'ready' | 'failed'

export interface BuildStatus {
  state: BuildState
  sha?: string
  reason?: string
  updatedAt?: string
  /** the published build, once ready */
  mount?: { app: string; branch: string }
  /** a queued or running build past its deadline: the builder died without saying so */
  stopped?: boolean
}

/** A build a person asked for, as long as this server remembers it. */
export interface BuildJob {
  /** the branch it was asked for; a pull request's own branch */
  branch: string
  sha: string
  state: BuildState
  reason?: string
  updatedAt: string
}

/** What a canvas's repository offers to build: its branches and its own open pull requests. */
export interface BuildChoices {
  repo: string
  /** the bound branch, the default choice */
  branch: string
  branches: { name: string; sha: string }[]
  pulls: { number: number; title: string; branch: string; sha: string }[]
  /** why pull requests are missing: the connection may not read them */
  pullsError?: string
  builderConnected: boolean
}

/** The mount server's slug rule, so Doop looks where the builder writes. */
export function mountSlug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .replace(/-+$/, '')
    .slice(0, 100)
    .replace(/^[.-]+/, '')
  return s || 'x'
}

export function buildStatusPath(repo: string, branch: string): string {
  return `/api/mounts/apps/_builds/status/${mountSlug(repo)}/${mountSlug(branch)}/status.json`
}

const BUILD_STATES: readonly BuildState[] = ['queued', 'building', 'ready', 'failed']

export function parseBuildStatus(value: unknown, now: number): BuildStatus | undefined {
  if (!isObj(value)) return undefined
  const state = BUILD_STATES.find((s) => s === value.state)
  if (!state) return undefined
  const sha = nonEmpty(value.sha)
  const reason = nonEmpty(value.reason)
  const updatedAt = nonEmpty(value.updatedAt)
  const { mount } = value
  const app = isObj(mount) ? nonEmpty(mount.app) : null
  const branch = isObj(mount) ? nonEmpty(mount.branch) : null
  const stopped = (state === 'queued' || state === 'building') && Date.parse(String(value.staleAfter)) < now
  return {
    state: stopped ? 'failed' : state,
    ...(stopped && { stopped }),
    ...(sha && { sha }),
    ...(reason && !stopped && { reason }),
    ...(updatedAt && { updatedAt }),
    ...(app && branch && { mount: { app, branch } }),
  }
}

/** The published build of a repository branch: the one the status names, else by the naming convention. */
export function publishedBuildOf(
  apps: MountedApp[],
  repo: string,
  branch: string,
  status?: BuildStatus,
): MountedApp | undefined {
  const { mount } = status ?? {}
  if (mount) return apps.find((a) => a.app === mount.app && a.branch === mount.branch)
  // ponytail: hand-published builds have no status, so match the app name to the repository name ("ev010" for
  // "ev010-ai-hair"); goes away once every build writes status.json with its mount.
  const name = mountSlug(repo.split('/').at(-1) ?? repo)
  return apps.find((a) => a.branch === mountSlug(branch) && (a.app === name || name.startsWith(`${a.app}-`)))
}

/** The published screen picture used as a static canvas backdrop. */
export function parseStaticMountTarget(mountUrl: string): { dir: string; key: string } | null {
  try {
    const u = new URL(mountUrl, 'http://localhost')
    if (!u.pathname.startsWith('/api/mounts/')) return null
    /* Standalone component pop-outs (?component=...) render a single isolated composable, never the full
       screen snapshot, so they must bypass static screen backdrops completely. */
    if (u.searchParams.get('component') || u.searchParams.has('view')) return null
    const isHtml = u.pathname.endsWith('.html')
    const dir = isHtml
      ? u.pathname.slice(0, u.pathname.lastIndexOf('/') + 1)
      : u.pathname.endsWith('/')
        ? u.pathname
        : `${u.pathname}/`
    const key =
      u.searchParams.get('screen') ||
      u.searchParams.get('preview') ||
      (isHtml ? u.pathname.slice(u.pathname.lastIndexOf('/') + 1, -5) : '')
    if (!key || !/^[a-zA-Z0-9._-]+$/.test(key)) return null
    return { dir, key }
  } catch {
    return null
  }
}
