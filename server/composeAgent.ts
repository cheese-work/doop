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
      }, 55_000)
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
  include_nodes: z.boolean().optional().describe('Include the full layout tree and editable node properties.'),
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
  replayBaseSha256: z.string().max(100).optional(),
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
export async function composeScreen(frame: Frame, input: ComposeInput, actor: Actor) {
  if (activeFrames.has(frame.id)) throw new Error('Compose frame busy; read again before retrying.')
  activeFrames.add(frame.id)
  try {
    return await applyComposeScreen(frame, input, actor)
  } finally {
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
  const result = receipt.parse(JSON.parse(await dispatch(frame, { ...command, includeNodes: input.include_nodes })))
  if (result.error || !result.source) throw new Error(result.error ?? 'No live source; publish a live-values build.')
  const first = composePreviews.get(frame.id)?.[0]
  if (first && (first.url !== url || first.buildId !== result.buildId)) composePreviews.delete(frame.id)
  await validatePicture(Buffer.from(result.png ?? '', 'base64')).catch((error: unknown) => {
    result.captureError ??= String(error) + '; retry a read for a picture.'
    delete result.png
  })
  if (!result.png && !result.applied)
    throw new Error(result.captureError ?? 'No picture; open the screen as an editor.')
  const previewId = content !== undefined ? randomUUID() : undefined
  if (content !== undefined) {
    const preview = {
      ...command,
      replay: true,
      buildId: result.buildId,
      previewId,
      replayBaseSha256: result.replayBaseSha256,
    }
    retainComposePreview(preview)
    publish(frame, preview)
    const message = 'Compose preview by ' + (actor.owner ?? actor.name) + ': ' + (Date.now() - started) + ' ms'
    logActivity(frame.canvasId, actor, message, frame.id)
  }
  const applyToPictureMs = result.png ? Date.now() - started : null
  const { nodes, undo, replayBaseSha256: _replayBase, ...data } = result
  return {
    ...data,
    previewId,
    ...(input.include_nodes ? { nodes } : {}),
    ...(content !== undefined ? { undo } : {}),
    actor,
    previewOnly: true,
    applyToPictureMs,
  }
}

// Whole-frame LRU eviction keeps the SHA chain intact for retained frames.
export function retainComposePreview(command: ComposeCommand) {
  const previous = composePreviews.get(command.frameId) ?? []
  const history = previous.filter((c) => c.url === command.url && c.buildId === command.buildId)
  history.push(command)
  composePreviews.delete(command.frameId)
  composePreviews.set(command.frameId, history)
  for (;;) {
    const all = [...composePreviews.values()].flat()
    if (
      composePreviews.size <= 100 &&
      all.length <= 1000 &&
      all.reduce((n, c) => n + (c.content?.length ?? 0), 0) <= 8_000_000
    )
      break
    const oldest = composePreviews.keys().next().value!
    if (composePreviews.size > 1) {
      composePreviews.delete(oldest)
      continue
    }
    // One hot frame can fill the budget alone. Checkpoint each file from its original
    // SHA to its latest accepted content; never trim a prefix off a dependent chain.
    const files = new Map<string | undefined, ComposeCommand>()
    for (const c of composePreviews.get(oldest)!) {
      const first = files.get(c.filePath)
      files.set(c.filePath, first ? { ...c, baseSha256: first.baseSha256 } : c)
    }
    if (files.size === all.length) {
      composePreviews.delete(oldest) // even the per-file snapshot exceeds the cache budget
      break
    }
    composePreviews.set(oldest, [...files.values()])
  }
}
