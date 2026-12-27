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
    const id = randomUUID()
    let timer: ReturnType<typeof setTimeout> | undefined
    return new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error('Editor timed out; apply outcome unknown. Read the screen before retrying.'))
      }, 40000)
      this.pending.set(id, { frame, editor, settle: resolve })
      send(id)
    }).finally(() => {
      clearTimeout(timer)
      this.pending.delete(id)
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
const sourceSchema = z.object({
  filePath: z.string().max(1000),
  content: z.string().max(1_000_000),
  sha256: z.string().max(100),
  readOnly: z.boolean(),
})
const receipt = z.object({
  applied: z.boolean().optional(),
  captureError: z.string().max(2000).optional(),
  undo: z.object({ file_path: z.string(), content: z.string().max(1_000_000), base_sha256: z.string() }).optional(),
  error: z.string().max(2000).optional(),
  buildId: z.string().max(200).optional(),
  source: sourceSchema.optional(),
  nodes: z.array(z.unknown()).max(5000).optional(),
  png: z.string().max(2_800_000).optional(),
})
let publish = (_frame: Frame, _command: ComposeCommand) => {}
export const composePreviews = new Map<string, ComposeCommand[]>()
let dispatch: (frame: Frame, command: ComposeCommand) => Promise<string> = async () => {
  throw new Error('Open the canvas as a signed-in editor with the Compose screen visible.')
}
export function wireComposeEditor(send: typeof dispatch, sync: typeof publish) {
  dispatch = send
  publish = sync
}
const activeFrames = new Set<string>()
let reservedChars = 0
export async function composeScreen(frame: Frame, input: ComposeInput, actor: Actor) {
  if (activeFrames.has(frame.id)) throw new Error('Compose frame busy; read again before retrying.')
  const chars = input.content?.length ?? 0
  if (input.content !== undefined) {
    const history = [...composePreviews.values()].flat()
    if (
      history.length + activeFrames.size >= 1000 ||
      (!composePreviews.has(frame.id) && composePreviews.size + activeFrames.size >= 100) ||
      history.reduce((sum, c) => sum + (c.content?.length ?? 0), reservedChars + chars) > 8_000_000
    )
      throw new Error('Preview history full; save accepted edits in a build and restart the preview session.')
  }
  activeFrames.add(frame.id)
  reservedChars += chars
  try {
    return await applyComposeScreen(frame, input, actor)
  } finally {
    reservedChars -= chars
    activeFrames.delete(frame.id)
  }
}
async function applyComposeScreen(frame: Frame, input: ComposeInput, actor: Actor) {
  const { file_path: filePath, content, base_sha256: baseSha256 } = input
  const url = detectMountUrl(frame.html)
  if (!url) throw new Error('Not a mounted Compose screen; use get_frame for HTML.')
  if (content !== undefined && (!filePath || !baseSha256))
    throw new Error('Read first; apply requires file_path and base_sha256.')
  const started = Date.now()
  const command = { frameId: frame.id, url, filePath, content, baseSha256 }
  const result = receipt.parse(JSON.parse(await dispatch(frame, command)))
  if (result.error || !result.source) throw new Error(result.error ?? 'No live source; publish a live-values build.')
  await validatePicture(Buffer.from(result.png ?? '', 'base64')).catch((error: unknown) => {
    result.captureError ??= String(error) + '; retry a read for a picture.'
    delete result.png
  })
  if (!result.png && !result.applied)
    throw new Error(result.captureError ?? 'No picture; open the screen as an editor.')
  if (content !== undefined) {
    const preview = { ...command, replay: true, buildId: result.buildId, previewId: randomUUID() }
    const history = composePreviews.get(frame.id) ?? []
    history.push(preview)
    composePreviews.set(frame.id, history)
    publish(frame, preview)
    const message = 'Compose preview by ' + (actor.owner ?? actor.name) + ': ' + (Date.now() - started) + ' ms'
    logActivity(frame.canvasId, actor, message, frame.id)
  }
  const applyToPictureMs = result.png ? Date.now() - started : null
  return { ...result, actor, previewOnly: true, applyToPictureMs }
}
