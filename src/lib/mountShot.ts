/* RC-715: only a browser can draw a mounted screen, so it sends the picture it just took for before/after. */
import { detectMountUrl } from '../../shared/mountApps'
import { api } from './api'
import { mountMetaUrl } from './mountBuild'
import { hasLiveEdits } from './mountLiveEdits'
import { useStore } from './store'

type MountShotSubject = { mountUrl: string; buildId: string; width: number; height: number }
const sent = new Map<string, string>()
/** What the live page shows; null if unready, edited, on another screen than the frame names, or of unread build. */
export function mountShotSubject(frameId: string): MountShotSubject | null {
  const { canvas, mountFrames } = useStore.getState()
  const frame = canvas?.frames.find((f) => f.id === frameId)
  const mountUrl = detectMountUrl(frame?.html)
  const page = mountFrames[frameId]
  if (!frame || !mountUrl || !page?.ready || page.url !== mountUrl || hasLiveEdits(frameId)) return null
  const { width, height } = frame
  if (!mountMetaUrl(mountUrl)) return { mountUrl, buildId: '', width, height }
  const el = document.querySelector<HTMLElement>(`iframe[data-mount-frame="${frameId}"][data-mount-shot-build]`)
  const buildId = el?.dataset.mountShotBuild
  return buildId ? { mountUrl, buildId, width, height } : null
}

/** Uncropped Compose pictures use backing pixels. Keep a mount that already drew at frame scale as-is. */
async function framePixelPng(png: Blob, dpr: number, { width, height }: MountShotSubject): Promise<Blob | null> {
  const bitmap = await createImageBitmap(png)
  try {
    const density = Math.min(dpr, bitmap.width / width, bitmap.height / height)
    if (density <= 1) return png
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width / density)
    canvas.height = Math.round(bitmap.height / density)
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  } finally {
    bitmap.close()
  }
}

/** `asked` is the subject when the capture was asked for: a page that has moved on since is not uploaded. */
export async function keepMountShot(
  frameId: string,
  png: Blob,
  asked: MountShotSubject | null,
  dpr: number,
  captureIsCurrent: () => boolean,
): Promise<void> {
  if (!asked) return
  const { mountUrl, buildId } = asked
  const state = `${mountUrl} ${buildId}`
  const canSend = () => {
    if (sent.get(frameId) === state || !captureIsCurrent()) return false
    const now = mountShotSubject(frameId)
    return now?.mountUrl === mountUrl && now.buildId === buildId
  }
  if (!canSend()) return
  const picture = dpr > 1 ? await framePixelPng(png, dpr, asked).catch(() => null) : png
  if (!picture || !canSend()) return
  sent.set(frameId, state)
  /* a viewer may not write (403), and a newer build may have landed (409): ask again at the next picture */
  await api.keepMountShot(frameId, mountUrl, buildId, picture).catch(() => {
    if (sent.get(frameId) === state) sent.delete(frameId)
  })
}
