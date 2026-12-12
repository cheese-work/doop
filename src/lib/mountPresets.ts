/* Responsive width presets for a mounted frame, and the Material 3 window size class a width falls in. */

export type MountBreakpoint = 'Compact' | 'Medium' | 'Expanded'

export interface MountWidthPreset {
  id: 'compact' | 'phone' | 'foldable' | 'tablet'
  label: string
  /** dp, which a mounted frame draws 1:1 in canvas px */
  width: number
}

export const MOUNT_WIDTH_PRESETS: readonly MountWidthPreset[] = [
  { id: 'compact', label: 'Compact', width: 360 },
  { id: 'phone', label: 'Phone', width: 412 },
  { id: 'foldable', label: 'Foldable', width: 680 },
  { id: 'tablet', label: 'Tablet', width: 960 },
]

/** Material 3 window size classes: Compact < 600dp, Medium < 840dp, Expanded from 840dp. */
export function breakpointFor(width: number): MountBreakpoint {
  if (width < 600) return 'Compact'
  if (width < 840) return 'Medium'
  return 'Expanded'
}

export function presetForWidth(width: number): MountWidthPreset | null {
  return MOUNT_WIDTH_PRESETS.find((p) => p.width === Math.round(width)) ?? null
}
