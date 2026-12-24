/**
 * Insert Mounted Screen (CHE-12926): the published `<app> / <branch>` mounts the server proxies at
 * `GET /api/mounts/apps/index.json`, and the frame a pick puts on the canvas. The frame is the same neutral mount
 * document the MCP `upsert_mount_frame` writes, so a designer and an agent produce identical frames.
 */
import {
  MOUNT_INDEX_PATH,
  mountMarkerHtml,
  mountUrlWithScreen,
  parseMountIndex,
  type MountedApp,
} from '../../shared/mountApps'
import type { Frame } from '../../shared/types'
import { api } from './api'
import { frameCenterPosition, stageViewportSize } from './framePlacement'
import { recordCreate } from './history'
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
    const apps = parseMountIndex(body)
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

/** Put the mounted screen on the active page, centred in the view, and select it. Throws what the API refused. */
export async function insertMountedScreen(
  canvasId: string,
  app: MountedApp,
  options: { screen?: string; preset?: MountScreenPreset },
): Promise<Frame> {
  const input = mountedScreenFrameInput(app, options)
  const { x, y } = frameCenterPosition(useStore.getState().viewport, stageViewportSize(), input)
  const frame = await api.createFrame(canvasId, {
    ...input,
    x,
    y,
    pageId: useStore.getState().activePageId ?? undefined,
  })
  const now = useStore.getState()
  if (now.canvas?.id === canvasId) {
    now.upsertFrame(frame)
    recordCreate(frame)
    now.select(frame.id)
  }
  return frame
}
