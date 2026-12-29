/**
 * The property edits previewed on each mount frame's live page (`host:setProp`). The live budget closes pages
 * (RC-301), and a page's overrides go with it, so the host keeps them and sends them again to the page that replaces it.
 *
 * ponytail: properties only. A modifier added, moved or removed (`host:*Stack*`) still goes with its page, since the
 * mount names its items itself; the Compose runtime has no stack edits. Replay a list of stack steps if one gets them.
 */
import type { HostToMount } from './neutralMountBridge'

export type MountPropEdit = Omit<Extract<HostToMount, { type: 'host:setProp' }>, 'reqId' | 'gesture'>

interface LiveEdit {
  edit: MountPropEdit
  /** the mount URL it was made on: a frame that mounts another page starts clean */
  url: string
  /** the page open now has it */
  sent: boolean
}

const edits = new Map<string, Map<string, LiveEdit>>()
const keyOf = (nodeId: string, key: string) => JSON.stringify([nodeId, key])

/** Keep the newest value of a property; `sent` once the open page has applied it. */
export function keepLiveEdit(frameId: string, url: string, edit: MountPropEdit, sent: boolean): void {
  /* an argument of a modifier: a new page has no item of that id */
  if (edit.key.startsWith('stack.')) return
  const frame = edits.get(frameId) ?? new Map<string, LiveEdit>()
  frame.set(keyOf(edit.nodeId, edit.key), { edit, url, sent })
  edits.set(frameId, frame)
}

/** An older value of this property is still waiting for its node to show. */
export const liveEditWaits = (frameId: string, nodeId: string, key: string): boolean =>
  edits.get(frameId)?.get(keyOf(nodeId, key))?.sent === false

/** The frame's page was given values its build does not hold. */
export const hasLiveEdits = (frameId: string): boolean => !!edits.get(frameId)?.size

/** Forget a property's edit, a node's, or (with neither) the frame's. */
export function forgetLiveEdits(frameId: string, nodeId?: string, key?: string): void {
  const frame = edits.get(frameId)
  for (const [k, { edit }] of frame ?? [])
    if ((!nodeId || edit.nodeId === nodeId) && (!key || edit.key === key)) frame?.delete(k)
}

/** Forget every frame `gone` names. */
export function forgetLiveEditsWhere(gone: (frameId: string) => boolean): void {
  for (const frameId of edits.keys()) if (gone(frameId)) edits.delete(frameId)
}

/** A new page is up: it has none of the edits, and those of another URL are not its own. */
export function requeueLiveEdits(frameId: string, url: string): void {
  const frame = edits.get(frameId)
  for (const [k, e] of frame ?? []) {
    if (e.url === url) e.sent = false
    else frame?.delete(k)
  }
}

/** The edits to send now: those the page lacks and whose node it shows. */
export function takeLiveEdits(frameId: string, shows: (nodeId: string) => boolean): MountPropEdit[] {
  const due = [...(edits.get(frameId)?.values() ?? [])].filter((e) => !e.sent && shows(e.edit.nodeId))
  for (const e of due) e.sent = true
  return due.map((e) => e.edit)
}

/** Test seam. */
export const resetLiveEditsForTests = (): void => edits.clear()
