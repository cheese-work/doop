/**
 * Insert Mounted Screen (CHE-12926): the published `<app> / <branch>` mounts the server proxies at
 * `GET /api/mounts/apps/index.json`, and the frame a pick puts on the canvas. The frame is the same neutral mount
 * document the MCP `upsert_mount_frame` writes, so a designer and an agent produce identical frames.
 */
import {
  buildStatusPath,
  MOUNT_INDEX_PATH,
  mountMarkerHtml,
  mountUrlWithScreen,
  parseBuildStatus,
  parseMountIndex,
  withBuildScreens,
  type BuildStatus,
  type MountedApp,
} from '../../shared/mountApps'
import { canvasPages, pageFrames } from '../../shared/pages'
import type { Frame } from '../../shared/types'
import { api } from './api'
import { frameCenterPosition, stageViewportSize } from './framePlacement'
import { recordCreates } from './history'
import { useStore } from './store'

export interface MountScreenPreset {
  id: 'mobile' | 'android' | 'tablet' | 'desktop'
  label: string
  width: number
  height: number
}

/** Viewport presets for a new mounted screen; the first is the default. */
export const MOUNT_SCREEN_PRESETS: readonly MountScreenPreset[] = [
  { id: 'mobile', label: 'Mobile 390×844', width: 390, height: 844 },
  { id: 'android', label: 'Android 412×915', width: 412, height: 915 },
  { id: 'tablet', label: 'Tablet 820×1180', width: 820, height: 1180 },
  { id: 'desktop', label: 'Desktop 1280×800', width: 1280, height: 800 },
]

export type MountedAppsState =
  | { status: 'ok'; apps: MountedApp[] }
  | { status: 'empty' }
  | { status: 'unconfigured' }
  | { status: 'error'; message: string }

/** What the index says, as a state the picker can show: never a blank list for a failure. */
export async function loadMountedApps(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<MountedAppsState> {
  try {
    const res = await fetchImpl(MOUNT_INDEX_PATH, {
      cache: 'no-store',
      signal,
      headers: { Accept: 'application/json' },
    })
    const body: unknown = await res.json().catch(() => undefined)
    if (res.status === 404 && (body as { error?: unknown } | undefined)?.error === 'mounts not configured')
      return { status: 'unconfigured' }
    if (!res.ok) {
      return {
        status: 'error',
        message:
          res.status === 502 || res.status === 504
            ? `The mount host is unavailable (HTTP ${res.status}). Try again in a moment.`
            : `The list of mounted apps could not be loaded (HTTP ${res.status}).`,
      }
    }
    if (body === undefined)
      return { status: 'error', message: 'The mount host answered with a list that could not be read.' }
    const apps = await withBuildScreens(parseMountIndex(body), async (app) => {
      const path = app.mountUrl.split(/[?#]/, 1)[0]!.replace(/\/+$/, '')
      const meta = await fetchImpl(`${path}/meta.json`, { cache: 'no-store', signal })
      return meta.ok ? meta.json() : undefined
    })
    /* an abort during the meta reads is swallowed there; the picker is gone all the same */
    signal?.throwIfAborted()
    return apps.length ? { status: 'ok', apps } : { status: 'empty' }
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e
    return { status: 'error', message: 'The mount host could not be reached. Check your connection and try again.' }
  }
}

/** The frame a pick creates: its title, size and the mount document. Pure, so it can be tested without a canvas. */
export function mountedScreenFrameInput(
  app: MountedApp,
  options: { screen?: string; preset?: MountScreenPreset },
): { name: string; html: string; width: number; height: number } {
  const screen = options.screen?.trim()
  const preset = options.preset ?? MOUNT_SCREEN_PRESETS[0]!
  return {
    name: `${app.app} / ${app.branch}${screen ? ` · ${screen}` : ''}`,
    html: mountMarkerHtml(mountUrlWithScreen(app.mountUrl, screen)),
    width: preset.width,
    height: preset.height,
  }
}

const GRID_COLUMNS = 8
const GRID_GAP = 80

/** One frame goes in the middle of the view; several form a grid below what the page already holds. */
function mountedScreenPositions(count: number, size: { width: number; height: number }, pageId: string | undefined) {
  const { canvas, viewport } = useStore.getState()
  const centre = frameCenterPosition(viewport, stageViewportSize(), size)
  if (count === 1 || !canvas) return [centre]
  const taken = pageFrames(canvas, pageId ?? canvasPages(canvas)[0]!.id)
  const origin = taken.length
    ? {
        x: Math.min(...taken.map((f) => f.x)),
        y: Math.max(...taken.map((f) => f.y + f.height)) + GRID_GAP,
      }
    : centre
  return Array.from({ length: count }, (_, i) => ({
    x: origin.x + (i % GRID_COLUMNS) * (size.width + GRID_GAP),
    y: origin.y + Math.floor(i / GRID_COLUMNS) * (size.height + GRID_GAP),
  }))
}

/**
 * Put screens of one published build on the active page, in order, as one undo step, and select them. With no
 * screen named, one frame with the build's default screen. Stops at the first frame the API refuses and returns
 * what landed, so the caller can tell how many did.
 */
export async function insertMountedScreens(
  canvasId: string,
  app: MountedApp,
  screens: string[],
  preset?: MountScreenPreset,
  pageId = useStore.getState().activePageId ?? undefined,
): Promise<Frame[]> {
  const inputs = (screens.length ? screens : [undefined]).map((screen) =>
    mountedScreenFrameInput(app, { screen, preset }),
  )
  const positions = mountedScreenPositions(inputs.length, inputs[0]!, pageId)
  const created: Frame[] = []
  for (const [i, input] of inputs.entries()) {
    try {
      const frame = await api.createFrame(canvasId, { ...input, ...positions[i]!, pageId })
      created.push(frame)
      const now = useStore.getState()
      if (now.canvas?.id === canvasId) now.upsertFrame(frame)
    } catch {
      break
    }
  }
  const now = useStore.getState()
  const [first] = created
  if (first && now.canvas?.id === canvasId && now.activePageId === (pageId ?? null)) {
    recordCreates(created)
    now.selectMany(created.map((f) => f.id))
    if (created.length > 1) now.requestFlyTo(first.id)
  }
  return created
}

/** A branch's build state on the mount host; null when it was never built. */
export async function loadBuildStatus(repo: string, branch: string, signal?: AbortSignal): Promise<BuildStatus | null> {
  const res = await fetch(buildStatusPath(repo, branch), { cache: 'no-store', signal })
  if (res.status === 404) return null
  const status = res.ok ? parseBuildStatus(await res.json(), Date.now()) : undefined
  if (!status) throw new Error(`build status could not be read (HTTP ${res.status})`)
  return status
}
