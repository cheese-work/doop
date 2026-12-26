/* RC-715: only a browser can draw a mounted screen, so it sends the picture it just took for before/after. */
import { detectMountUrl } from '../../shared/mountApps'
import { api } from './api'
import { fetchBuildId, mountMetaUrl } from './mountBuild'
import { hasLiveEdits } from './mountLiveEdits'
import { mountBuildsRead } from './mountPagePool'
import { useStore } from './store'

const sent = new Map<string, string>()

export async function keepMountShot(frameId: string, png: Blob): Promise<void> {
  const mountUrl = detectMountUrl(useStore.getState().canvas?.frames.find((f) => f.id === frameId)?.html)
  /* a page showing unsaved value edits is not the build */
  if (!mountUrl || hasLiveEdits(frameId)) return
  const meta = mountMetaUrl(mountUrl)
  const buildId = meta ? (mountBuildsRead.get(meta) ?? (await fetchBuildId(meta)) ?? '') : ''
  const state = `${mountUrl} ${buildId}`
  if (sent.get(frameId) === state) return
  sent.set(frameId, state)
  /* a viewer may not write (403), and a newer build may have landed (409): ask again at the next picture */
  await api.keepMountShot(frameId, mountUrl, buildId, png).catch(() => sent.delete(frameId))
}
