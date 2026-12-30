// @vitest-environment happy-dom
import { it, expect } from 'vitest'
import { boundedPng, matchesRender } from '../src/lib/askCrops'
import { emptyMountState } from '../src/lib/neutralMountBridge'
import type { Frame } from '../shared/types'
it('caps each crop and the whole pair', async () => {
  const side = await boundedPng(async (s) => new Blob([new Uint8Array(1024000 * s)]))
  expect(atob(side).length).toBe(512000)
  await expect(boundedPng(async () => new Blob([new Uint8Array(512001)]))).rejects.toThrow()
})
it('waits for the exact HTML revision and the exact preview on a shared build', () => {
  const frame = { id: 'a', updatedAt: 2, rendered: 3 } as Frame
  const receipt = { frameId: 'a', updatedAt: 2, rendered: 3 }
  expect(matchesRender(receipt, frame)).toBe(true)
  expect(matchesRender(receipt, { ...frame, rendered: 4 })).toBe(false)
  const mount = { ...emptyMountState('/app'), ready: true, buildId: 'B', askPreview: { id: 'second', build: 'B' } }
  for (const previewId of ['first', 'second', 'third'])
    expect(matchesRender({ frameId: 'a', buildId: 'B', previewId }, frame, mount)).toBe(previewId === 'second')
})
