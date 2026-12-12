import type { Frame } from '../../shared/types'
import { api, errorMessage } from './api'
import { recordCreate } from './history'
import { componentPopoutUrl, findMountComponent, mountFrameHtml } from './neutralMountBridge'
import { useStore } from './store'

/** Gap between a frame and the preview popped out beside it, in canvas pixels. */
export const POPOUT_GAP = 48

/** What a popped-out component frame is made of, before it is saved. Pure so its URL and place can be tested. */
export function componentPopoutFrameInput(
  source: Pick<Frame, 'name' | 'x' | 'y' | 'width' | 'height' | 'pageId'>,
  mountUrl: string,
  component: { id: string; name: string },
) {
  const url = componentPopoutUrl(mountUrl, component.id)
  return {
    url,
    input: {
      name: `${source.name} › ${component.name}`,
      x: Math.round(source.x + source.width + POPOUT_GAP),
      y: Math.round(source.y),
      width: source.width,
      height: source.height,
      html: mountFrameHtml(url),
      ...(source.pageId ? { pageId: source.pageId } : {}),
    },
  }
}

/**
 * Open one component alone, in a sibling frame beside its parent screen. A component already popped out is
 * selected again rather than duplicated. Resolves true when the frame is on the canvas.
 */
export async function popOutMountComponent(frameId: string, componentId: string): Promise<boolean> {
  const store = useStore.getState()
  const canvas = store.canvas
  const source = canvas?.frames.find((f) => f.id === frameId)
  const mount = store.mountFrames[frameId]
  const component = mount ? findMountComponent(mount.components, componentId) : null
  if (!canvas || !source || !mount || !component) return false
  const { url, input } = componentPopoutFrameInput(source, mount.url, component)
  const existing = canvas.frames.find((f) => f.html.includes(`content="${url}"`))
  if (existing) {
    store.select(existing.id)
    return true
  }
  let created: Frame
  try {
    created = await api.createFrame(canvas.id, input)
  } catch (err) {
    useStore.getState().pushNotice(errorMessage(err, 'Couldn’t pop the component out onto the canvas'))
    return false
  }
  const now = useStore.getState()
  if (now.canvas?.id !== canvas.id) return true
  now.upsertFrame(created)
  recordCreate(created)
  now.select(created.id)
  return true
}
