import { describe, expect, it } from 'vitest'
import { MOUNT_WIDTH_PRESETS, breakpointFor, presetForWidth } from '../src/lib/mountPresets'

describe('mount width presets', () => {
  it('lists the four responsive presets in order', () => {
    expect(MOUNT_WIDTH_PRESETS.map((p) => [p.id, p.label, p.width])).toEqual([
      ['compact', 'Compact', 360],
      ['phone', 'Phone', 412],
      ['foldable', 'Foldable', 680],
      ['tablet', 'Tablet', 960],
    ])
  })

  it('classifies widths by the Material 3 window size classes', () => {
    expect(breakpointFor(0)).toBe('Compact')
    expect(breakpointFor(599)).toBe('Compact')
    expect(breakpointFor(600)).toBe('Medium')
    expect(breakpointFor(839)).toBe('Medium')
    expect(breakpointFor(840)).toBe('Expanded')
    expect(breakpointFor(1400)).toBe('Expanded')
  })

  it('gives the preset a width matches, or none', () => {
    expect(presetForWidth(412)?.id).toBe('phone')
    expect(presetForWidth(411)).toBeNull()
  })

  it('maps the presets onto the expected classes', () => {
    expect(MOUNT_WIDTH_PRESETS.map((p) => breakpointFor(p.width))).toEqual(['Compact', 'Compact', 'Medium', 'Expanded'])
  })
})
