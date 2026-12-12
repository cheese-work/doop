// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mountScaleStyle } from '../src/components/PrototypePlayer'

describe('prototype player mount scaling', () => {
  it('uses zoom (pixel density) on Chromium, never a stretching transform', () => {
    expect(mountScaleStyle(1.5, true)).toEqual({ zoom: 1.5 })
    expect(mountScaleStyle(2, true)).not.toHaveProperty('transform')
  })
  it('keeps the transform elsewhere and does nothing at 1×', () => {
    expect(mountScaleStyle(1.5, false)).toEqual({ transform: 'scale(1.5)' })
    expect(mountScaleStyle(1, true)).toEqual({})
  })
})
