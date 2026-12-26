/**
 * Live apply of a mounted file (RC-436): what a person types is sent to the mount after a short pause, one request
 * at a time (each carries the digest of the source it was typed on), newest text next. A text the mount refused is
 * not sent again against the same digest, and its reason shows only once typing has paused. Only typing arms this,
 * and only for a draft typed on the open digest: one typed on another (or unknown) digest waits for the Apply button.
 */
import { mountSourceKey, useMountDrafts } from './mountDrafts'
import { useStore } from './store'

const SOURCE_APPLY_DEBOUNCE_MS = 150
const SOURCE_REFUSAL_QUIET_MS = 800
const REFUSED_KEPT = 5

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
  /** the text as typed: what the draft, a refusal and an Esc are matched against */
  content: string
  /** the bytes that went to the mount, when they are not the typed text (RC-524) */
  file?: string
  baseSha256: string
  auto: boolean
  /** Esc was pressed while it was out: its answer is not what the person wants to keep */
  discarded?: boolean
}

/** reqId → the source text that was sent, so `mount:sourceApplied` can confirm exactly it */
export const pendingSource = new Map<string, SentSource>()
const live = new Map<string, Live>()
/** frame → the text an Esc is putting back, until the mount confirms or refuses it */
const restoring = new Map<string, { filePath: string; content: string }>()
/** frameId → the digest the mount rolled back to after a failed render (RC-199): nothing typed goes until it is read */
const rereading = new Map<string, string>()
/** source key → the digest, and the texts the mount refused against it with its reason */
const refused = new Map<string, { sha256: string; reasons: Map<string, string> }>()

const sourceOf = (frameId: string) => useStore.getState().mountFrames[frameId]?.source ?? null
const draftOf = (frameId: string, filePath: string) =>
  useMountDrafts.getState().sources[mountSourceKey(frameId, filePath)]
/** The text an Esc is putting back in this file. One kept for another file is never read or dropped by it. */
const restoringIn = (frameId: string, filePath: string): string | undefined => {
  const waiting = restoring.get(frameId)
  return waiting?.filePath === filePath ? waiting.content : undefined
}
const restoreDone = (frameId: string, filePath: string): void => {
  if (restoring.get(frameId)?.filePath === filePath) restoring.delete(frameId)
}
const isOut = (frameId: string, filePath?: string) =>
  [...pendingSource.values()].some((p) => p.frameId === frameId && (!filePath || p.filePath === filePath))

/**
 * An unsent draft typed on another digest. Not while a send is out or a failed render is being read back: the answer
 * moves the draft's digest on.
 */
function waitsForApply(frameId: string, source: { filePath: string; content: string; sha256: string }): boolean {
  const draft = draftOf(frameId, source.filePath)
  if (draft === undefined || draft === source.content || isOut(frameId, source.filePath) || rereading.has(frameId))
    return false
  return useMountDrafts.getState().bases[mountSourceKey(frameId, source.filePath)] !== source.sha256
}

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
  const store = useStore.getState()
  if (store.mountFrames[frameId]!.sourceStatus === 'error')
    store.patchMountFrame(frameId, { sourceStatus: 'idle', sourceMessage: null })
  if (waitsForApply(frameId, source)) {
    cancelSourceApply(frameId)
    return null
  }
  const entry: Live = { filePath: source.filePath, send, due: false, typedAt: Date.now() }
  live.set(frameId, entry)
  if (store.mountFrames[frameId]!.sourceLive !== source.filePath)
    store.patchMountFrame(frameId, { sourceLive: source.filePath })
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
  if (rereading.has(frameId) || isOut(frameId)) {
    entry.due = true
    return
  }
  entry.due = false
  if (waitsForApply(frameId, source)) return cancelSourceApply(frameId)
  const draft = draftOf(frameId, source.filePath)
  if (draft === undefined) return
  /* typed back to the source: nothing is unsent, so nothing may resurface when the source changes */
  if (draft === source.content) {
    restoreDone(frameId, source.filePath)
    return useMountDrafts.getState().clearSourceDraft(frameId, source.filePath)
  }
  const known = refused.get(mountSourceKey(frameId, source.filePath))
  const reason = known?.sha256 === source.sha256 ? known.reasons.get(draft) : undefined
  if (reason !== undefined) showRefusal(frameId, entry.filePath, draft, reason)
  else if (!entry.send(frameId, draft, true)) restoreDone(frameId, source.filePath)
}

/**
 * Esc: drop what is unsent. A text of this file still out will be applied by the mount, so the text from before it
 * becomes the draft and goes after the answer, on its new digest. Until the mount answers that one, Esc keeps going
 * back to the same text: a second press changes nothing.
 */
export function discardSourceDraft(frameId: string, send: Send): void {
  const source = sourceOf(frameId)
  if (!source) return
  const drafts = useMountDrafts.getState()
  const waiting = restoringIn(frameId, source.filePath)
  if (waiting === undefined && !isOut(frameId, source.filePath))
    return drafts.clearSourceDraft(frameId, source.filePath)
  for (const sent of pendingSource.values())
    if (sent.frameId === frameId && sent.filePath === source.filePath) sent.discarded = true
  if (waiting !== undefined && draftOf(frameId, source.filePath) === waiting) return
  const content = waiting ?? source.content
  restoring.set(frameId, { filePath: source.filePath, content })
  drafts.setSourceDraft(frameId, source.filePath, content, source)
  queueSourceApply(frameId, send)
}

/** The mount applied what was sent: an Esc is done unless this is the text it discarded. Call before the draft goes. */
export function sourceConfirmed({ frameId, filePath, content, discarded }: SentSource): void {
  if (!discarded || draftOf(frameId, filePath) === content) restoreDone(frameId, filePath)
}

/** After an answer: send what was typed while it was out. `rolledBackTo` is the digest read after a failed render. */
export function sendQueuedSource(frameId: string, rolledBackTo?: string): void {
  const entry = live.get(frameId)
  /* typed since the Apply that did not draw, perhaps over its text: it goes on the rolled-back source */
  if (entry && rolledBackTo) useMountDrafts.getState().rebaseSourceDraft(frameId, entry.filePath, rolledBackTo)
  if (entry?.due) flush(frameId)
}

/** A failed render: hold what was typed until the rolled-back source is read. */
export function holdForReread(sent: SentSource): void {
  /* an Esc restore that did not draw is over, as a refused one is */
  if (restoringIn(sent.frameId, sent.filePath) === sent.content) restoreDone(sent.frameId, sent.filePath)
  rereading.set(sent.frameId, sent.baseSha256)
}

/** The read answered, or failed: the digest that was awaited, if one was. */
export function endReread(frameId: string): string | undefined {
  const awaited = rereading.get(frameId)
  rereading.delete(frameId)
  return awaited
}

function showRefusal(frameId: string, filePath: string, content: string, message: string): void {
  const entry = live.get(frameId)
  const show = () => {
    if (sourceOf(frameId)?.filePath === filePath && draftOf(frameId, filePath) === content)
      useStore.getState().patchMountFrame(frameId, { sourceStatus: 'error', sourceMessage: message })
  }
  if (!entry) return show()
  clearTimeout(entry.quiet)
  entry.quiet = setTimeout(show, Math.max(0, entry.typedAt + SOURCE_REFUSAL_QUIET_MS - Date.now()))
}

/** The mount refused what was sent. A click on Apply hears at once; a live send waits for a pause in typing. */
export function sourceRefused(sent: SentSource, message: string): void {
  const { frameId, filePath, content, baseSha256 } = sent
  if (restoringIn(frameId, filePath) === content) restoreDone(frameId, filePath)
  const key = mountSourceKey(frameId, filePath)
  let known = refused.get(key)
  if (known?.sha256 !== baseSha256) refused.set(key, (known = { sha256: baseSha256, reasons: new Map() }))
  known.reasons.set(content, message)
  /* each is a whole file: keep only the last few */
  if (known.reasons.size > REFUSED_KEPT) known.reasons.delete(known.reasons.keys().next().value!)
  if (sourceOf(frameId)?.filePath !== filePath) return
  const store = useStore.getState()
  if (!sent.auto) return store.patchMountFrame(frameId, { sourceStatus: 'error', sourceMessage: message })
  store.patchMountFrame(frameId, { sourceStatus: 'idle', sourceMessage: null })
  if (draftOf(frameId, filePath) === content) showRefusal(frameId, filePath, content, message)
}

/** Stop sending by itself (another file or frame): the draft stays and Apply offers it. */
export function cancelSourceApply(frameId: string): void {
  rereading.delete(frameId)
  stopTimers(live.get(frameId))
  restoring.delete(frameId)
  if (live.delete(frameId)) useStore.getState().patchMountFrame(frameId, { sourceLive: null })
}

/** The editor closed or moved to another file. Closing it does not call off an Esc the mount has yet to answer. */
export function leaveSourceEditor(frameId: string): void {
  const source = sourceOf(frameId)
  const waiting = source ? restoringIn(frameId, source.filePath) : undefined
  if (source && waiting !== undefined && draftOf(frameId, source.filePath) === waiting) return
  cancelSourceApply(frameId)
}

/** A new document: it never answers what the old one was asked, and may accept what the old one refused. */
export function dropSourceRequests(frameId: string): void {
  cancelSourceApply(frameId)
  for (const [reqId, sent] of pendingSource) {
    if (sent.frameId !== frameId) continue
    pendingSource.delete(reqId)
    /* an Esc waiting for this answer has nothing left to restore */
    const source = sourceOf(frameId)
    if (source?.filePath === sent.filePath)
      useMountDrafts.getState().clearSourceDraft(frameId, sent.filePath, source.content)
  }
  for (const key of refused.keys()) if ((JSON.parse(key) as string[])[0] === frameId) refused.delete(key)
  const store = useStore.getState()
  if (store.mountFrames[frameId]?.sourceStatus === 'applying') store.patchMountFrame(frameId, { sourceStatus: 'idle' })
}

export function resetLiveApplyForTests(): void {
  for (const entry of live.values()) stopTimers(entry)
  live.clear()
  restoring.clear()
  rereading.clear()
  pendingSource.clear()
  refused.clear()
}
