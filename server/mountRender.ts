import { detectMountUrl } from '../shared/mountApps.ts'
import type { Frame } from '../shared/types.ts'

/** The server's Chromium never loads a mounted screen, so its picture of one is blank (RC-448). */
export class MountNotRenderableError extends Error {
  constructor(frameName: string, canvasId?: string, publishFailure?: string) {
    super(
      `"${frameName}" is a live mount, which the server cannot draw (it would come out blank). ` +
        (canvasId
          ? `No browser picture yet. Open /c/${canvasId} as a signed-in editor, select this frame, and let it draw.`
          : 'Export it from the open canvas in a browser.') +
        (publishFailure ? ` Publish picture unavailable (${publishFailure}).` : ''),
    )
    this.name = 'MountNotRenderableError'
  }
}

export function assertServerRenderable(frame: Pick<Frame, 'name' | 'html'>): void {
  if (detectMountUrl(frame.html)) throw new MountNotRenderableError(frame.name)
}
