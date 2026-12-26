/**
 * Unsent input for a neutral extension mount: Inspector property fields and the source editor.
 *
 * What a person typed stays here until the mount confirms that exact value (`mount:propApplied`,
 * `mount:sourceApplied`) or they discard it (Esc). Blur, a refusal and a change of selection never
 * clear it, so nothing typed is lost before it is sent or discarded; only a Reset the mount confirmed
 * drops the value it refused for that prop (RC-269, `neutralMountBridge.ts`). Drafts are kept in `localStorage`
 * (`doop-mount-drafts-v1`) and read back when the store is created, so a reload keeps them too; they
 * show again as soon as the mount reports its tree.
 */
import { create } from 'zustand'

const MOUNT_DRAFTS_KEY = 'doop-mount-drafts-v1'

interface Persisted {
  drafts: Record<string, string>
  sources: Record<string, string>
  /** source key → digest the draft was typed on; none (also a draft stored before this) means unknown */
  bases: Record<string, string>
}

interface MountDraftState extends Persisted {
  setDraft(frameId: string, nodeId: string, key: string, value: string): void
  /** Drop the draft; with `onlyIfEquals` only when it is that exact value (the mount confirmed it). */
  clearDraft(frameId: string, nodeId: string, key: string, onlyIfEquals?: string): void
  /** `open` is the source typed on: a new draft takes its digest, an older draft keeps the one it has. */
  setSourceDraft(frameId: string, filePath: string, content: string, open?: { content: string; sha256: string }): void
  /** The mount applied an edit of this file: what is still unsent was typed on top of it. */
  rebaseSourceDraft(frameId: string, filePath: string, sha256: string): void
  clearSourceDraft(frameId: string, filePath: string, onlyIfEquals?: string): void
  reset(): void
}

export const mountDraftKey = (frameId: string, nodeId: string, key: string): string =>
  JSON.stringify([frameId, nodeId, key])

export const mountSourceKey = (frameId: string, filePath: string): string => JSON.stringify([frameId, filePath])

function stringMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (typeof v === 'object' && v !== null && !Array.isArray(v))
    for (const [k, val] of Object.entries(v)) if (typeof val === 'string') out[k] = val
  return out
}

export function readPersistedDrafts(): Persisted {
  try {
    const raw = localStorage.getItem(MOUNT_DRAFTS_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    const o = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
    return { drafts: stringMap(o.drafts), sources: stringMap(o.sources), bases: stringMap(o.bases) }
  } catch {
    return { drafts: {}, sources: {}, bases: {} }
  }
}

function persist(s: Persisted): void {
  try {
    if (Object.keys(s.drafts).length === 0 && Object.keys(s.sources).length === 0)
      localStorage.removeItem(MOUNT_DRAFTS_KEY)
    else
      localStorage.setItem(MOUNT_DRAFTS_KEY, JSON.stringify({ drafts: s.drafts, sources: s.sources, bases: s.bases }))
  } catch {
    /* private mode or a full disk: the draft just does not survive a reload */
  }
}

export const useMountDrafts = create<MountDraftState>((set) => ({
  ...readPersistedDrafts(),
  setDraft: (frameId, nodeId, key, value) =>
    set((s) => ({ drafts: { ...s.drafts, [mountDraftKey(frameId, nodeId, key)]: value } })),
  clearDraft: (frameId, nodeId, key, onlyIfEquals) =>
    set((s) => {
      const k = mountDraftKey(frameId, nodeId, key)
      if (!(k in s.drafts)) return s
      if (onlyIfEquals !== undefined && s.drafts[k] !== onlyIfEquals) return s
      const drafts = { ...s.drafts }
      delete drafts[k]
      return { drafts }
    }),
  setSourceDraft: (frameId, filePath, content, open) =>
    set((s) => {
      const k = mountSourceKey(frameId, filePath)
      const fresh = open && (!(k in s.sources) || s.sources[k] === open.content)
      return { sources: { ...s.sources, [k]: content }, ...(fresh ? { bases: { ...s.bases, [k]: open.sha256 } } : {}) }
    }),
  rebaseSourceDraft: (frameId, filePath, sha256) =>
    set((s) => {
      const k = mountSourceKey(frameId, filePath)
      return k in s.sources ? { bases: { ...s.bases, [k]: sha256 } } : s
    }),
  clearSourceDraft: (frameId, filePath, onlyIfEquals) =>
    set((s) => {
      const k = mountSourceKey(frameId, filePath)
      if (!(k in s.sources)) return s
      if (onlyIfEquals !== undefined && s.sources[k] !== onlyIfEquals) return s
      const sources = { ...s.sources }
      delete sources[k]
      const bases = { ...s.bases }
      delete bases[k]
      return { sources, bases }
    }),
  reset: () => set({ drafts: {}, sources: {}, bases: {} }),
}))

useMountDrafts.subscribe((s, prev) => {
  if (s.drafts !== prev.drafts || s.sources !== prev.sources || s.bases !== prev.bases) persist(s)
})
