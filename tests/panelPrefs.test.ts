// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PANEL_PREFS_KEY, readPanelPrefs, writePanelPref } from '../src/lib/panelPrefs'

describe('panel visibility preferences', () => {
  beforeEach(() => localStorage.clear())

  it('has no preference until one is written', () => {
    expect(readPanelPrefs()).toEqual({})
  })
  it('keeps each panel independently and ignores junk', () => {
    writePanelPref('layers', false)
    writePanelPref('agents', false)
    writePanelPref('inspector', true)
    expect(readPanelPrefs()).toEqual({ layers: false, agents: false, inspector: true })
    localStorage.setItem(PANEL_PREFS_KEY, JSON.stringify({ layers: 'no', agents: false, extra: 1 }))
    expect(readPanelPrefs()).toEqual({ agents: false })
    localStorage.setItem(PANEL_PREFS_KEY, '[1]')
    expect(readPanelPrefs()).toEqual({})
    localStorage.setItem(PANEL_PREFS_KEY, '{oops')
    expect(readPanelPrefs()).toEqual({})
  })
  it('hydrates the store synchronously, so a reload restores the layout', async () => {
    writePanelPref('layers', false)
    writePanelPref('inspector', false)
    vi.resetModules()
    const { useStore } = await import('../src/lib/store')
    expect(useStore.getState().layersOpen).toBe(false)
    expect(useStore.getState().inspectorHidden).toBe(true)
    useStore.getState().setInspectorHidden(false)
    useStore.getState().setLayersOpen(true)
    expect(readPanelPrefs()).toEqual({ layers: true, inspector: true })
  })
})
