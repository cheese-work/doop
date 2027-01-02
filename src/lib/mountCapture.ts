import type { Frame } from '../../shared/types'
import { isConstrainedWebKit } from './layoutZoom'
import { getMountSnapshotFullUrl, getMountSnapshotUrl } from './mountKeepAlive'
import { wakeMount } from './mountWake'
import { mountSnapshotError, requestMountSnapshot } from './neutralMountBridge'
import { currentPageCanvas } from './pages'
import { useStore } from './store'

/* a real Compose page took 20 s to boot over a tunnel */
const WAKE_TIMEOUT_MS = 60_000
const POLL_MS = 200
/* the same pause the canvas gives a ready page before its first picture (FrameView) */
const SETTLE_MS = 600

export type MountCapture =
  | { png: Blob; atRest: boolean }
  | { png: null; reason: 'notLoaded' | 'noAnswer' | 'selectFirst' }
  | { png: null; reason: 'error'; detail: string }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const snapshot = (frame: Frame, scale: number) => requestMountSnapshot(frame.id, scale, undefined, 'fullFrame')

/** Boot the frame's page (it is a picture at rest) and capture it once it is ready. */
async function captureWoken(frame: Frame, scale: number): Promise<{ png: Blob | null; ready: boolean }> {
  const release = wakeMount(frame.id)
  try {
    const deadline = Date.now() + WAKE_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (useStore.getState().mountFrames[frame.id]?.ready) {
        await sleep(SETTLE_MS)
        /* one attempt: a ready page that does not answer in time will not answer a second one either */
        return { png: await snapshot(frame, scale), ready: true }
      }
      await sleep(POLL_MS)
    }
    return { png: null, ready: false }
  } finally {
    release()
  }
}

/** The PNG of a mount: its live page's, woken if it is on the open page; else the picture a frame at rest shows (RC-301;
 *  at the picture's own density, whatever `scale`). */
export async function captureMount(frame: Frame, scale: number): Promise<MountCapture> {
  const onPage = currentPageCanvas()?.frames.some((f) => f.id === frame.id && !f.hidden)
  const open = await snapshot(frame, scale)
  if (open) return { png: open, atRest: false }
  /* iOS WebKit gives an unselected frame no live page however long it is woken: do not wait for one */
  const webKit = isConstrainedWebKit()
  const woken = onPage && !webKit ? await captureWoken(frame, scale) : null
  if (woken?.png) return { png: woken.png, atRest: false }
  const url = getMountSnapshotFullUrl(frame.id) ?? getMountSnapshotUrl(frame.id, true)
  const picture = url
    ? await fetch(url).then(
        (r) => (r.ok ? r.blob() : null),
        () => null,
      )
    : null
  if (picture) return { png: picture, atRest: true }
  const detail = mountSnapshotError(frame.id)
  if (detail) return { png: null, reason: 'error', detail }
  if (woken?.ready ?? useStore.getState().mountFrames[frame.id]?.ready) return { png: null, reason: 'noAnswer' }
  return { png: null, reason: webKit ? 'selectFirst' : 'notLoaded' }
}

/** The picture's density against the frame it shows; undefined when it cannot be read. */
export async function pngScale(png: Blob, frame: Frame): Promise<number | undefined> {
  try {
    const { width } = await createImageBitmap(png)
    return Math.round((width / frame.width) * 100) / 100
  } catch {
    return undefined
  }
}
