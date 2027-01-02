// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { mountDraftKey, mountSourceKey, readPersistedDrafts, useMountDrafts } from '../src/lib/mountDrafts'

describe('mount drafts persist across reload (CHE-12284 P3)', () => {
  beforeEach(() => localStorage.clear())
  it('mount drafts are written to localStorage and read back', () => {
    useMountDrafts.getState().setDraft('f', 'n', 'color', '#12')
    useMountDrafts.getState().setSourceDraft('f', 'a.txt', 'edit')
    expect(JSON.parse(localStorage.getItem('doop-mount-drafts-v1')!)).toEqual({
      drafts: { [mountDraftKey('f', 'n', 'color')]: '#12' },
      sources: { [mountSourceKey('f', 'a.txt')]: 'edit' },
      bases: {},
    })
    expect(readPersistedDrafts().drafts[mountDraftKey('f', 'n', 'color')]).toBe('#12')
    useMountDrafts.getState().reset()
    expect(localStorage.getItem('doop-mount-drafts-v1')).toBeNull()
    localStorage.setItem('doop-mount-drafts-v1', '{not json')
    expect(readPersistedDrafts()).toEqual({ drafts: {}, sources: {}, bases: {} })
  })
})
