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

export const MOUNT_DRAFTS_KEY = 'doop-mount-drafts-v1'

interface Persisted {
  drafts: Record<string, string>
  sources: Record<string, string>
}

interface MountDraftState extends Persisted {
  setDraft(frameId: string, nodeId: string, key: string, value: string): void
  /** Drop the draft; with `onlyIfEquals` only when it is that exact value (the mount confirmed it). */
  clearDraft(frameId: string, nodeId: string, key: string, onlyIfEquals?: string): void
  setSourceDraft(frameId: string, filePath: string, content: string): void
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
    return { drafts: stringMap(o.drafts), sources: stringMap(o.sources) }
  } catch {
    return { drafts: {}, sources: {} }
  }
}

function persist(s: Persisted): void {
  try {
    if (Object.keys(s.drafts).length === 0 && Object.keys(s.sources).length === 0)
      localStorage.removeItem(MOUNT_DRAFTS_KEY)
    else localStorage.setItem(MOUNT_DRAFTS_KEY, JSON.stringify({ drafts: s.drafts, sources: s.sources }))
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
  setSourceDraft: (frameId, filePath, content) =>
    set((s) => ({ sources: { ...s.sources, [mountSourceKey(frameId, filePath)]: content } })),
  clearSourceDraft: (frameId, filePath, onlyIfEquals) =>
    set((s) => {
      const k = mountSourceKey(frameId, filePath)
      if (!(k in s.sources)) return s
      if (onlyIfEquals !== undefined && s.sources[k] !== onlyIfEquals) return s
      const sources = { ...s.sources }
      delete sources[k]
      return { sources }
    }),
  reset: () => set({ drafts: {}, sources: {} }),
}))

useMountDrafts.subscribe((s, prev) => {
  if (s.drafts !== prev.drafts || s.sources !== prev.sources) persist(s)
})
