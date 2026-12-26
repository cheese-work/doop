/* RC-715: only a browser can draw a mounted screen, so it sends the picture it just took for before/after. */
import { detectMountUrl } from '../../shared/mountApps'
import { api } from './api'
import { mountMetaUrl } from './mountBuild'
import { hasLiveEdits } from './mountLiveEdits'
import { useStore } from './store'

type MountShotSubject = Record<'mountUrl' | 'buildId', string>

const sent = new Map<string, string>()

/** What the live page shows; null if unready, edited, on another screen than the frame names, or of unread build. */
export function mountShotSubject(frameId: string): MountShotSubject | null {
  const { canvas, mountFrames } = useStore.getState()
  const mountUrl = detectMountUrl(canvas?.frames.find((f) => f.id === frameId)?.html)
  const page = mountFrames[frameId]
  if (!mountUrl || !page?.ready || page.url !== mountUrl || hasLiveEdits(frameId)) return null
  if (!mountMetaUrl(mountUrl)) return { mountUrl, buildId: '' }
  const el = document.querySelector<HTMLElement>(`iframe[data-mount-frame="${frameId}"][data-mount-shot-build]`)
  const buildId = el?.dataset.mountShotBuild
  return buildId ? { mountUrl, buildId } : null
}

/** `asked` is the subject when the capture was asked for: a page that has moved on since is not uploaded. */
export async function keepMountShot(frameId: string, png: Blob, asked: MountShotSubject | null): Promise<void> {
  const now = mountShotSubject(frameId)
  if (!asked || !now || now.mountUrl !== asked.mountUrl || now.buildId !== asked.buildId) return
  const state = `${now.mountUrl} ${now.buildId}`
  if (sent.get(frameId) === state) return
  sent.set(frameId, state)
  /* a viewer may not write (403), and a newer build may have landed (409): ask again at the next picture */
  await api.keepMountShot(frameId, now.mountUrl, now.buildId, png).catch(() => sent.delete(frameId))
}
