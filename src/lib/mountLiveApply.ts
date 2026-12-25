/**
 * Live apply of a mounted file (RC-436): what a person types is sent to the mount after a short pause, one request
 * at a time (each carries the digest of the source it was typed on), newest text next. A text the mount refused is
 * not sent again against the same digest, and its reason shows only once typing has paused. Only typing arms this:
 * a draft restored from `localStorage`, or one left by a reload or a change of file, waits for the Apply button.
 */
import { mountSourceKey, useMountDrafts } from './mountDrafts'
import { useStore } from './store'

const SOURCE_APPLY_DEBOUNCE_MS = 150
const SOURCE_REFUSAL_QUIET_MS = 800

type Send = (frameId: string, content: string, auto: boolean) => boolean
interface Live {
  filePath: string
  send: Send
  timer?: ReturnType<typeof setTimeout>
  quiet?: ReturnType<typeof setTimeout>
  /** the pause ended while a request was out: send when it answers */
  due: boolean
  typedAt: number
}
export interface SentSource {
  frameId: string
  filePath: string
  content: string
  baseSha256: string
  auto: boolean
}

/** reqId → the source text that was sent, so `mount:sourceApplied` can confirm exactly it */
export const pendingSource = new Map<string, SentSource>()
const live = new Map<string, Live>()
/** frameId → the digest the mount rolled back to after a failed render (RC-199): nothing typed goes until it is read */
const rereading = new Map<string, string>()
/** source key → the digest, and the texts the mount refused against it with its reason */
const refused = new Map<string, { sha256: string; reasons: Map<string, string> }>()

const sourceOf = (frameId: string) => useStore.getState().mountFrames[frameId]?.source ?? null
const draftOf = (frameId: string, filePath: string) =>
  useMountDrafts.getState().sources[mountSourceKey(frameId, filePath)]

function stopTimers(entry: Live | undefined): void {
  if (!entry) return
  clearTimeout(entry.timer)
  clearTimeout(entry.quiet)
  entry.due = false
}

/** The person is typing in the open file: nothing goes until `queueSourceApply` (an IME composition ends there). */
export function holdSourceApply(frameId: string, send: Send): Live | null {
  const source = sourceOf(frameId)
  if (!source || source.readOnly) return null
  stopTimers(live.get(frameId))
  const entry: Live = { filePath: source.filePath, send, due: false, typedAt: Date.now() }
  live.set(frameId, entry)
  const store = useStore.getState()
  const st = store.mountFrames[frameId]!
  if (st.sourceStatus === 'error')
    store.patchMountFrame(frameId, { sourceLive: source.filePath, sourceStatus: 'idle', sourceMessage: null })
  else if (st.sourceLive !== source.filePath) store.patchMountFrame(frameId, { sourceLive: source.filePath })
  return entry
}

/** Send the newest draft once typing pauses. */
export function queueSourceApply(frameId: string, send: Send): void {
  const entry = holdSourceApply(frameId, send)
  if (entry) entry.timer = setTimeout(() => flush(frameId), SOURCE_APPLY_DEBOUNCE_MS)
}

function flush(frameId: string): void {
  const entry = live.get(frameId)
  const source = sourceOf(frameId)
  if (!entry || !source || source.readOnly || source.filePath !== entry.filePath) return
  if (rereading.has(frameId) || [...pendingSource.values()].some((p) => p.frameId === frameId)) {
    entry.due = true
    return
  }
  entry.due = false
  const draft = draftOf(frameId, source.filePath)
  if (draft === undefined || draft === source.content) return
  const known = refused.get(mountSourceKey(frameId, source.filePath))
  const reason = known?.sha256 === source.sha256 ? known.reasons.get(draft) : undefined
  if (reason !== undefined) showRefusal(frameId, entry.filePath, reason)
  else entry.send(frameId, draft, true)
}

/** After an answer: send what was typed while it was out. */
export function sendQueuedSource(frameId: string): void {
  if (live.get(frameId)?.due) flush(frameId)
}

/** A failed render: hold what was typed until the rolled-back source is read. */
export function holdForReread(sent: SentSource): void {
  rereading.set(sent.frameId, sent.baseSha256)
}

/** The read answered, or failed: the digest that was awaited, if one was. */
export function endReread(frameId: string): string | undefined {
  const awaited = rereading.get(frameId)
  rereading.delete(frameId)
  return awaited
}

function showRefusal(frameId: string, filePath: string, message: string): void {
  const entry = live.get(frameId)
  const show = () => {
    if (sourceOf(frameId)?.filePath === filePath)
      useStore.getState().patchMountFrame(frameId, { sourceStatus: 'error', sourceMessage: message })
  }
  if (!entry) return show()
  clearTimeout(entry.quiet)
  entry.quiet = setTimeout(show, Math.max(0, entry.typedAt + SOURCE_REFUSAL_QUIET_MS - Date.now()))
}

/** The mount refused what was sent. A click on Apply hears at once; a live send waits for a pause in typing. */
export function sourceRefused(sent: SentSource, message: string): void {
  const { frameId, filePath, content, baseSha256 } = sent
  const key = mountSourceKey(frameId, filePath)
  let known = refused.get(key)
  if (known?.sha256 !== baseSha256) refused.set(key, (known = { sha256: baseSha256, reasons: new Map() }))
  known.reasons.set(content, message)
  if (sourceOf(frameId)?.filePath !== filePath) return
  const store = useStore.getState()
  if (!sent.auto) return store.patchMountFrame(frameId, { sourceStatus: 'error', sourceMessage: message })
  store.patchMountFrame(frameId, { sourceStatus: 'idle', sourceMessage: null })
  if (draftOf(frameId, filePath) === content) showRefusal(frameId, filePath, message)
}

/** Stop sending by itself (another file or frame): the draft stays and Apply offers it. */
export function cancelSourceApply(frameId: string): void {
  rereading.delete(frameId)
  stopTimers(live.get(frameId))
  if (live.delete(frameId)) useStore.getState().patchMountFrame(frameId, { sourceLive: null })
}

/** A new document: it never answers what the old one was asked, and may accept what the old one refused. */
export function dropSourceRequests(frameId: string): void {
  cancelSourceApply(frameId)
  for (const [reqId, sent] of pendingSource) if (sent.frameId === frameId) pendingSource.delete(reqId)
  for (const key of refused.keys()) if ((JSON.parse(key) as string[])[0] === frameId) refused.delete(key)
  const store = useStore.getState()
  if (store.mountFrames[frameId]?.sourceStatus === 'applying') store.patchMountFrame(frameId, { sourceStatus: 'idle' })
}

export function resetLiveApplyForTests(): void {
  for (const entry of live.values()) stopTimers(entry)
  live.clear()
  rereading.clear()
  pendingSource.clear()
  refused.clear()
}
