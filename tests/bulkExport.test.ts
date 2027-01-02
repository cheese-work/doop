// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import type { Frame } from '../shared/types'
import { zipFrameImages } from '../src/lib/bulkExport'
import { renderFrameExport } from '../src/lib/frameExport'

vi.mock('../src/lib/frameExport', () => ({ renderFrameExport: vi.fn() }))

const frame = (id: string, name: string) => ({ id, name }) as Frame

it('zips one PNG per frame, keeps names apart and lists what failed or is only a picture', async () => {
  vi.mocked(renderFrameExport).mockImplementation(async (f) => {
    if (f.id === 'c') return { ok: false, message: 'did not load' }
    if (f.id === 'e') throw new Error('boom')
    const note = f.id === 'd' ? 'picture at rest' : undefined
    return { ok: true, blob: new Blob([f.id]), fileName: 'Home@2x.png', ...(note ? { note } : {}) }
  })
  const progress = vi.fn()
  const result = await zipFrameImages(
    ['a', 'b', 'c', 'd', 'e'].map((id) => frame(id, id.toUpperCase())),
    'png',
    2,
    { onProgress: progress },
  )
  const zip = await JSZip.loadAsync(await result.zip!.arrayBuffer())
  expect(Object.keys(zip.files)).toEqual(['Home@2x.png', 'Home@2x (2).png', 'Home@2x (3).png'])
  expect(await zip.files['Home@2x (2).png']!.async('string')).toBe('b')
  expect(result.failed).toEqual([
    { name: 'C', message: 'did not load' },
    { name: 'E', message: 'boom' },
  ])
  expect(result.notes).toEqual([{ name: 'D', message: 'picture at rest' }])
  expect(progress.mock.calls.map((call) => call[0])).toEqual([0, 1, 2, 3, 4])
})

it('stops when the person closes the modal, and makes no ZIP when nothing rendered', async () => {
  const abort = new AbortController()
  abort.abort()
  vi.mocked(renderFrameExport).mockClear()
  const result = await zipFrameImages([frame('a', 'A')], 'png', 1, { signal: abort.signal })
  expect(renderFrameExport).not.toHaveBeenCalled()
  expect(result.zip).toBeNull()
})
