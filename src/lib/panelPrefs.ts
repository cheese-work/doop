/**
 * The person's Layers / Inspector / Agents visibility, kept in `localStorage` so a reload (F5) restores
 * the layout they left. Read synchronously when the store is created, so the first paint is already right.
 * A missing, corrupt or unavailable entry means "no preference": every panel keeps its default.
 */
export const PANEL_PREFS_KEY = 'doop-panel-prefs-v1'

export interface PanelPrefs {
  layers?: boolean
  inspector?: boolean
  agents?: boolean
}

const PANELS = ['layers', 'inspector', 'agents'] as const

export function readPanelPrefs(): PanelPrefs {
  try {
    const raw = localStorage.getItem(PANEL_PREFS_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const out: PanelPrefs = {}
    for (const key of PANELS) {
      const v = (parsed as Record<string, unknown>)[key]
      if (typeof v === 'boolean') out[key] = v
    }
    return out
  } catch {
    return {}
  }
}

/** Merge one panel's choice into the stored preferences. */
export function writePanelPref(panel: (typeof PANELS)[number], open: boolean): void {
  try {
    localStorage.setItem(PANEL_PREFS_KEY, JSON.stringify({ ...readPanelPrefs(), [panel]: open }))
  } catch {
    /* private mode: the choice just doesn't stick */
  }
}
