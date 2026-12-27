// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runComposeCommand } from '../src/lib/composeAgent'
import {
  applyMountMessage,
  emptyMountState,
  registerMountWindow,
  resetMountBridgeForTests,
  type HostToMount,
  type MountSource,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'

const url = '/api/mounts/apps/test/main/?screen=Home'
let source: MountSource
let refused = false
let missingPicture = false
let posted: HostToMount[]
beforeEach(() => {
  resetMountBridgeForTests()
  source = {
    filePath: 'Home.kt',
    content: 'Text("Old")',
    sha256: 'h0',
    language: 'kotlin',
    highlightLine: null,
    readOnly: false,
  }
  refused = false
  missingPicture = false
  posted = []
  useStore.setState({ mountFrames: { f: { ...emptyMountState(url), ready: true, buildId: 'build1' } } })
  registerMountWindow('f', {
    postMessage: vi.fn((m: HostToMount) => {
      posted.push(m)
      if (m.type === 'host:requestSource') applyMountMessage('f', { type: 'mount:source', reqId: m.reqId, ...source })
      if (m.type === 'host:applySource') {
        if (refused)
          return applyMountMessage('f', {
            type: 'mount:sourceError',
            reqId: m.reqId,
            filePath: source.filePath,
            message: 'STRUCTURE_CHANGE',
          })
        source = { ...source, content: m.content, sha256: source.sha256 + '1' }
        applyMountMessage('f', {
          type: 'mount:sourceApplied',
          reqId: m.reqId,
          filePath: source.filePath,
          sha256: source.sha256,
        })
      }
      if (m.type === 'host:captureSnapshot')
        applyMountMessage(
          'f',
          missingPicture
            ? { type: 'mount:snapshotError', reqId: m.reqId, message: 'no surface' }
            : { type: 'mount:snapshot', reqId: m.reqId, png: 'iVBORw0KGgo=', width: 1, height: 1 },
        )
    }),
  } as unknown as Window)
})
const read = () => runComposeCommand({ frameId: 'f', url })
const edit = (over = {}) =>
  runComposeCommand({ frameId: 'f', url, filePath: 'Home.kt', content: 'Text("New")', baseSha256: 'h0', ...over })
describe('Compose live edit through mount transport', () => {
  it('reads source and picture, applies and returns an inverse edit that restores it', async () => {
    expect((await read()).source.content).toBe('Text("Old")')
    const changed = await edit()
    expect(changed.source.content).toBe('Text("New")')
    if (!('png' in changed)) throw new Error('no picture')
    expect(changed.png).toBeTruthy()
    const undo = changed.undo!
    await edit({ filePath: undo.file_path, content: undo.content, baseSha256: undo.base_sha256 })
    expect(source.content).toBe('Text("Old")')
  })
  it('does not interrupt an editor interacting with the screen', async () => {
    useStore.getState().patchMountFrame('f', { interact: true })
    await expect(edit()).rejects.toThrow('interacting')
    expect(posted).toEqual([])
  })
  it('never writes with stale source or a mismatched file', async () => {
    await expect(edit({ baseSha256: 'stale' })).rejects.toThrow('Source changed')
    await expect(edit({ filePath: 'Other.kt' })).rejects.toThrow('file')
    expect(posted.some((m) => m.type === 'host:applySource')).toBe(false)
  })
  it('keeps runtime refusal actionable and does not replace the original source', async () => {
    refused = true
    await expect(edit()).rejects.toThrow('structural edits need a build')
    expect(source.content).toBe('Text("Old")')
  })
  it('says when an edit applied but no picture was returned', async () => {
    missingPicture = true
    await expect(edit()).rejects.toThrow('edit may have applied')
    expect(source.content).toBe('Text("New")')
  })
  it('does not write read-only sources or replay another build', async () => {
    source.readOnly = true
    await expect(edit()).rejects.toThrow('read-only')
    source.readOnly = false
    await edit({ replay: true, buildId: 'old' })
    expect(posted.some((m) => m.type === 'host:applySource')).toBe(false)
  })
  it('replays an accepted preview in a viewer and skips an already applied preview', async () => {
    await edit({ replay: true, buildId: 'build1' })
    expect(posted.some((m) => m.type === 'host:captureSnapshot')).toBe(false)
    const count = posted.filter((m) => m.type === 'host:applySource').length
    await edit({ replay: true, buildId: 'build1' })
    expect(posted.filter((m) => m.type === 'host:applySource')).toHaveLength(count)
  })
})
