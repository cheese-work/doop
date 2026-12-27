import { logActivity } from './actions.ts'
import type { ComposeCommand } from '../shared/composeAgent.ts'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Actor, Frame } from '../shared/types.ts'
import { detectMountUrl } from '../shared/mountApps.ts'
import { validatePicture } from './mountPicture.ts'
export class ComposeBroker {
  private pending = new Map<string, { frame: string; editor: unknown; settle: (value: string) => void }>()
  request(frame: string, editor: unknown, send: (id: string) => void): Promise<string> {
    if ([...this.pending.values()].some((p) => p.frame === frame))
      return Promise.reject(new Error('Compose frame busy; read again before retrying.'))
    return new Promise((resolve, reject) => {
      const id = randomUUID()
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('Editor timed out; apply outcome unknown. Read the screen before retrying.'))
      }, 25000)
      this.pending.set(id, {
        frame,
        editor,
        settle: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
      })
      send(id)
    })
  }
  reply(id: string, editor: unknown, value: string): boolean {
    const p = this.pending.get(id)
    if (!p || p.editor !== editor) return false
    this.pending.delete(id)
    p.settle(value)
    return true
  }
}
export const composeBroker = new ComposeBroker()
export const composeShape = {
  frame_id: z.string(),
  file_path: z.string().max(1000).optional(),
  content: z.string().max(1_000_000).optional(),
  base_sha256: z.string().max(100).optional(),
}
export type ComposeInput = z.infer<z.ZodObject<typeof composeShape>>
const receipt = z.object({
  undo: z.object({ file_path: z.string(), content: z.string().max(1_000_000), base_sha256: z.string() }).optional(),
  error: z.string().max(2000).optional(),
  buildId: z.string().max(200).optional(),
  source: z
    .object({
      filePath: z.string().max(1000),
      content: z.string().max(1_000_000),
      sha256: z.string().max(100),
      readOnly: z.boolean(),
    })
    .optional(),
  nodes: z.array(z.unknown()).max(5000).optional(),
  png: z.string().max(2_800_000).optional(),
})
let publish = (_frame: Frame, _command: ComposeCommand) => {}
export const composePreviews = new Map<string, ComposeCommand>()
let dispatch: (frame: Frame, command: ComposeCommand) => Promise<string> = async () => {
  throw new Error('Open the canvas as a signed-in editor with the Compose screen visible.')
}
export function wireComposeEditor(send: typeof dispatch, sync: typeof publish) {
  dispatch = send
  publish = sync
}
export async function composeScreen(frame: Frame, input: ComposeInput, actor: Actor) {
  const { file_path: filePath, content, base_sha256: baseSha256 } = input
  const url = detectMountUrl(frame.html)
  if (!url) throw new Error('Not a mounted Compose screen; use get_frame for HTML.')
  if (content !== undefined && (!filePath || !baseSha256))
    throw new Error('Read first; apply requires file_path and base_sha256.')
  const started = Date.now()
  const command = { frameId: frame.id, url, filePath, content, baseSha256 }
  const result = receipt.parse(JSON.parse(await dispatch(frame, command)))
  if (result.error) throw new Error(result.error)
  if (!result.source || !result.png)
    throw new Error('Editor returned no source or picture; open a live-values build and read again.')
  await validatePicture(Buffer.from(result.png, 'base64'))
  if (content !== undefined) {
    const preview = { ...command, replay: true, buildId: result.buildId }
    composePreviews.set(frame.id, preview)
    if (composePreviews.size > 100) composePreviews.delete(composePreviews.keys().next().value!)
    publish(frame, preview)
    const message = 'Compose preview by ' + (actor.owner ?? actor.name) + ': ' + (Date.now() - started) + ' ms'
    logActivity(frame.canvasId, actor, message, frame.id)
  }
  return { ...result, actor, previewOnly: true, applyToPictureMs: Date.now() - started }
}
