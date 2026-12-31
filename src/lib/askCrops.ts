import { framePageId } from '../../shared/pages'
import { wakeMount } from './mountWake'
import type { AgentTask, CardTarget, Frame } from '../../shared/types'
import { frameShows, inspectElement } from './frameBridge'
import { clipToFrame, rasterizeFrame, type ClipRect } from './frameRaster'
import { findMountNode, parseMountNodeId, requestMountSnapshot, type MountFrameState } from './neutralMountBridge'
import { useStore } from './store'

export type AskCrop = { bounds: ClipRect; png: string }
// Keep the original raster local only until we know where the target moved.
export type AskSource = { bounds: ClipRect; source: Blob; width: number; height: number }
export type AskPair = { before: AskCrop; after: AskCrop }
type Receipt = NonNullable<AgentTask['askRender']>

export function matchesRender(render: Receipt, frame: Frame, mount?: MountFrameState) {
  if (frame.id !== render.frameId) return false
  return 'previewId' in render
    ? !!mount?.ready &&
        mount.askPreview?.id === render.previewId &&
        mount.askPreview.build === render.buildId &&
        (!mount.buildId || mount.buildId === render.buildId)
    : !mount && frame.updatedAt === render.updatedAt && (frame.rendered ?? 0) === render.rendered
}

export async function boundedPng(encode: (scale: number) => Promise<Blob>) {
  for (let scale = 1; scale >= 1 / 256; scale /= 2) {
    const blob = await encode(scale)
    if (blob.size && blob.size <= 512000) {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      let binary = ''
      for (const b of bytes) binary += String.fromCharCode(b)
      return btoa(binary)
    }
  }
  throw new Error('Picture too large')
}

export async function captureAsk({ frameId, selector }: CardTarget, render?: Receipt): Promise<AskSource> {
  const read = () => {
    const s = useStore.getState()
    const frame = s.canvas?.frames.find((f) => f.id === frameId)
    const mount = s.mountFrames[frameId]
    return frame && (!render || matchesRender(render, frame, mount)) ? { frame, mount } : null
  }
  if (render && !read())
    await new Promise<void>((resolve, reject) => {
      const off = useStore.subscribe(() => {
        if (read()) {
          off()
          clearTimeout(timer)
          resolve()
        }
      })
      const timer = setTimeout(() => {
        off()
        reject(new Error('Render unavailable'))
      }, 30000)
    })
  const subject = read()
  if (!subject || !selector) throw new Error('Missing target')
  const { frame, mount } = subject
  const current = () => {
    const now = read()
    if (
      now?.frame.html !== frame.html ||
      now.frame.updatedAt !== frame.updatedAt ||
      now.mount?.revision !== mount?.revision ||
      now.mount?.askPreview !== mount?.askPreview
    )
      throw new Error('Target changed')
  }
  if (!mount && !(await frameShows(frameId, frame.html))) throw new Error('Frame not ready')
  const rect = mount
    ? findMountNode(mount.nodes, parseMountNodeId(selector))?.bounds
    : (await inspectElement(frameId, selector))?.rect
  const bounds = rect && clipToFrame(rect, frame)
  if (!bounds) throw new Error('Selection unavailable')
  current()
  const source = mount
    ? await requestMountSnapshot(frameId, 1, 6000, 'fullFrame')
    : await rasterizeFrame(frame, { scale: 1, type: 'png' })
  current()
  if (!source) throw new Error('Picture unavailable')
  return { bounds, source, width: frame.width, height: frame.height }
}

async function crop({ source, width, height }: AskSource, bounds: ClipRect) {
  const image = await createImageBitmap(source)
  try {
    const sx = image.width / width,
      sy = image.height / height
    const png = await boundedPng(async (scale) => {
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(bounds.width * scale))
      c.height = Math.max(1, Math.round(bounds.height * scale))
      const ctx = c.getContext('2d')
      if (!ctx) throw new Error('Canvas unavailable')
      ctx.drawImage(image, bounds.x * sx, bounds.y * sy, bounds.width * sx, bounds.height * sy, 0, 0, c.width, c.height)
      return new Promise<Blob>((resolve, reject) =>
        c.toBlob((b) => (b ? resolve(b) : reject(new Error('Encode failed')))),
      )
    })
    return { bounds, png }
  } finally {
    image.close()
  }
}

async function pairAtSameBounds(before: AskSource, after: AskSource): Promise<AskPair> {
  const a = before.bounds,
    b = after.bounds
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y)
  const bounds = {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  }
  return { before: await crop(before, bounds), after: await crop(after, bounds) }
}

// A pending Ask belongs to its submitted card even after the reply is dismissed.
export function followAsk(canvasId: string, card: AgentTask, before: AskSource, ready: (pair: AskPair | null) => void) {
  if (!card.scope) return
  const release = wakeMount(card.scope.frameId)
  const finish = () => {
    off()
    clearTimeout(timer)
    release()
  }
  const check = () => {
    const state = useStore.getState()
    if (state.canvas?.id !== canvasId) return finish()
    const live = state.tasks.find((t) => t.id === card.id)
    // Retry can come from Activity or the bar. Keep one subscription for both.
    if (!live || live.failedAt || !live.endedAt) return
    const { scope, askRender } = live
    if (!askRender || !scope) return finish()
    // Only the active page mounts frames, even when culling is disabled.
    const frame = state.canvas.frames.find((f) => f.id === scope.frameId)
    if (frame && framePageId(state.canvas, frame) !== state.activePageId) return
    off()
    clearTimeout(timer)
    void captureAsk(scope, askRender)
      .then((after) => pairAtSameBounds(before, after))
      .then(ready, () => ready(null))
      .finally(release)
  }
  const off = useStore.subscribe(check)
  const timer = setTimeout(
    () => {
      finish()
      ready(null)
    },
    30 * 60 * 1000,
  )
  check()
}
