/**
 * Unsent Inspector input for a neutral extension mount.
 *
 * What a person typed into a property field stays here until the mount confirms that exact value
 * (`mount:propApplied`) or they discard it (Esc). Blur, a refusal and a change of selection never
 * clear it, so nothing typed is lost before it is sent or discarded.
 */
import { create } from 'zustand'

interface MountDraftState {
  drafts: Record<string, string>
  setDraft(frameId: string, nodeId: string, key: string, value: string): void
  /** Drop the draft; with `onlyIfEquals` only when it is that exact value (the mount confirmed it). */
  clearDraft(frameId: string, nodeId: string, key: string, onlyIfEquals?: string): void
  reset(): void
}

export const mountDraftKey = (frameId: string, nodeId: string, key: string): string =>
  JSON.stringify([frameId, nodeId, key])

export const useMountDrafts = create<MountDraftState>((set) => ({
  drafts: {},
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
  reset: () => set({ drafts: {} }),
}))
