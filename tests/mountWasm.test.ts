// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mountWasmUrl } from '../src/lib/mountWasm'

const frame = `${window.location.origin}/api/mounts/apps/demo/main/?build=1`

describe('which wasm a mount frame may ask for', () => {
  it("is one of its own app and branch's files", () => {
    expect(mountWasmUrl(frame, 'a1b2.wasm')).toBe(`${window.location.origin}/api/mounts/apps/demo/main/a1b2.wasm`)
    expect(mountWasmUrl('/api/mounts/apps/demo/main/index.html', 'pkg/app.wasm')).toContain('/demo/main/pkg/app.wasm')
  })

  it.each([
    '../other/x.wasm',
    'a/../../x.wasm',
    '%2e%2e/x.wasm',
    '/api/canvases.wasm',
    '//evil.test/x.wasm',
    'https://evil.test/x.wasm',
    'meta.json',
    'x.wasm?to=/api/canvases',
    '.hidden/x.wasm',
    7,
  ])('is never %s', (path) => expect(mountWasmUrl(frame, path)).toBeNull())

  it('is nothing for a frame that is not a mount', () => {
    for (const src of ['about:blank', '/c/abc', 'https://evil.test/api/mounts/apps/demo/main/'])
      expect(mountWasmUrl(src, 'a.wasm')).toBeNull()
  })
})
