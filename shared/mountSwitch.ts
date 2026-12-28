/**
 * Switching a page's mounted screens to another published branch of the same app, in place (RC-619). Only a frame's
 * HTML (and its default name) changes, so ids, positions, sizes, comments and links stay. A screen the target build
 * does not list becomes a plain message that remembers what it showed, so a later switch brings it back.
 */
import { detectMountUrl, mountMarkerHtml, mountUrlWithScreen, type MountedApp } from './mountApps.ts'

const MISSING_META = 'doop-missing-screen'
const MOUNT_URL = /^\/api\/mounts\/apps\/([^/?#]+)\/([^/?#]+)\/?(?:\?([^#]*))?/

interface SwitchFrame {
  id: string
  name: string
  html: string
}

interface MountRef {
  url: string
  app: string
  branch: string
  query: string
  screen: string | undefined
  missing: boolean
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** What a frame mounts, or mounted before its screen went missing; null for any other frame. */
export function mountRef(html: string): MountRef | null {
  const live = detectMountUrl(html)
  const url = live ?? new RegExp(`<meta name="${MISSING_META}" content="([^"]*)">`).exec(html)?.[1]
  const [, app, branch, query = ''] = MOUNT_URL.exec(url ?? '') ?? []
  if (!url || !app || !branch) return null
  const screen = new URLSearchParams(query).get('screen') ?? undefined
  return { url, app: decode(app), branch: decode(branch), query, screen, missing: !live }
}

/** `Sa004Home` and `Home` are one screen of `sa004`. */
export function screenKey(screen: string, app: string): string {
  /* a separator between two digits stays: `Price-1.5` is not `Price-15`. Letters of any script stay too */
  const flat = (s: string) => s.toLowerCase().replace(/(?<!\d)[\s._-]+|[\s._-]+(?!\d)/g, '')
  const name = flat(screen)
  const prefix = flat(app)
  return name.startsWith(prefix) && name !== prefix ? name.slice(prefix.length) : name
}

function findScreen(screens: string[], wanted: string, app: string): string | undefined {
  if (screens.includes(wanted)) return wanted
  return screens.find((s) => screenKey(s, app) === screenKey(wanted, app))
}

const defaultName = (app: string, branch: string, screen: string | undefined) =>
  screen ? `${app} / ${branch} · ${screen}` : `${app} / ${branch}`

/** The frame's query on the target's mount url, which may carry its own; the target's wins for the same key. */
function withQuery(mountUrl: string, query: string): string {
  const taken = new URLSearchParams(mountUrl.split('?')[1])
  const kept = query.split('&').filter((p) => p && !taken.has(new URLSearchParams(p).keys().next().value!))
  return kept.length ? `${mountUrl}${mountUrl.includes('?') ? '&' : '?'}${kept.join('&')}` : mountUrl
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

function missingHtml(url: string, message: string): string {
  return `<!doctype html><html><head><meta name="${MISSING_META}" content="${url}"></head><body style="margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box;font:16px/1.5 system-ui,sans-serif;text-align:center;background:#f7f7f7;color:#111"><p>${escapeHtml(message)}</p></body></html>`
}

interface MountSwitchPlan {
  /** how many of the frames belong to the app */
  found: number
  changes: { frameId: string; patch: { html: string; name?: string } }[]
  missing: { frameId: string; screen: string }[]
  /** screens of the target build that no frame shows: offered, never added */
  added: string[]
}

/**
 * The writes that move `frames` to `target`. A build that lists no screens cannot say what is missing, so every
 * frame keeps its screen name.
 */
export function planMountSwitch(frames: SwitchFrame[], target: MountedApp): MountSwitchPlan {
  const plan: MountSwitchPlan = { found: 0, changes: [], missing: [], added: [] }
  const shown = new Set<string>()
  for (const frame of frames) {
    const ref = mountRef(frame.html)
    if (!ref || ref.app !== target.app) continue
    plan.found++
    const listed = ref.screen && findScreen(target.screens, ref.screen, ref.app)
    if (listed) shown.add(listed)
    if (ref.branch === target.branch && !ref.missing) continue
    const gone = !!ref.screen && !listed && target.screens.length > 0
    const screen = listed || ref.screen
    /* a missing screen keeps the name it was asked for, so switching back finds it */
    const url = mountUrlWithScreen(withQuery(target.mountUrl, ref.query), gone ? ref.screen : screen)
    const name =
      frame.name === defaultName(ref.app, ref.branch, ref.screen)
        ? defaultName(target.app, target.branch, screen)
        : undefined
    if (gone) plan.missing.push({ frameId: frame.id, screen: ref.screen! })
    const html = gone
      ? missingHtml(url, `Screen “${ref.screen}” is not in ${target.app} / ${target.branch}.`)
      : ref.missing
        ? mountMarkerHtml(url)
        : frame.html.replaceAll(ref.url, url)
    plan.changes.push({ frameId: frame.id, patch: { html, ...(name && { name }) } })
  }
  plan.added = target.screens.filter((s) => !shown.has(s))
  return plan
}

/** How many of these frames show each branch of `app`. */
export function mountBranches(frames: SwitchFrame[], app: string): Map<string, number> {
  const branches = new Map<string, number>()
  for (const frame of frames) {
    const ref = mountRef(frame.html)
    if (ref && ref.app === app) branches.set(ref.branch, (branches.get(ref.branch) ?? 0) + 1)
  }
  return branches
}

/** The branch of `app` these frames already show, when it is not `branch`. */
export function otherMountBranch(frames: SwitchFrame[], app: string, branch: string): string | undefined {
  return [...mountBranches(frames, app).keys()].find((shown) => shown !== branch)
}

/** Each app these frames mount, with the branches of it they show (a screen missing from a branch counts). */
export function pageMounts(frames: SwitchFrame[]): { app: string; branches: string[] }[] {
  const mounts = new Map<string, Set<string>>()
  for (const frame of frames) {
    const ref = mountRef(frame.html)
    if (ref) mounts.set(ref.app, (mounts.get(ref.app) ?? new Set()).add(ref.branch))
  }
  return [...mounts].map(([app, branches]) => ({ app, branches: [...branches] }))
}

/** The app and branch a mount url names; null for any other url. */
export function mountNames(mountUrl: string): { app: string; branch: string } | null {
  const [, app, branch] = MOUNT_URL.exec(mountUrl) ?? []
  return app && branch ? { app: decode(app), branch: decode(branch) } : null
}
