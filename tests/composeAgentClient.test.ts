// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runComposeCommand, syncComposePreview } from '../src/lib/composeAgent'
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
let largePicture = false
let changeBuild = false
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
  largePicture = false
  changeBuild = false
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
      if (m.type === 'host:captureSnapshot') {
        if (changeBuild) useStore.getState().patchMountFrame('f', { buildId: 'build2' })
        applyMountMessage(
          'f',
          missingPicture
            ? { type: 'mount:snapshotError', reqId: m.reqId, message: 'no surface' }
            : {
                type: 'mount:snapshot',
                reqId: m.reqId,
                png: largePicture ? Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64') : 'iVBORw0KGgo=',
                width: 1,
                height: 1,
              },
        )
      }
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
    const result = await edit()
    expect(result).toMatchObject({
      applied: true,
      captureError: expect.stringContaining('Picture unavailable'),
      undo: { content: 'Text("Old")', base_sha256: 'h01' },
    })
    expect(source.content).toBe('Text("New")')
    if (!('undo' in result) || !result.undo) throw new Error('missing inverse edit')
    missingPicture = false
    await edit({ filePath: result.undo.file_path, content: result.undo.content, baseSha256: result.undo.base_sha256 })
    expect(source.content).toBe('Text("Old")')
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

it('does not replay over a human edit after an accepted preview', async () => {
  const command = {
    frameId: 'f',
    url,
    filePath: 'Home.kt',
    content: 'Text("New")',
    baseSha256: 'h0',
    replay: true,
    buildId: 'build1',
  }
  await syncComposePreview(command)
  expect(source.content).toBe('Text("New")')
  source = { ...source, content: 'Text("Human")', sha256: 'human-sha' }
  await syncComposePreview(command)
  expect(source.content).toBe('Text("Human")')
  expect(posted.filter((m) => m.type === 'host:applySource')).toHaveLength(1)
})

it.each(['oversized', 'build changed'])('keeps an applied receipt and undo when capture is %s', async (failure) => {
  largePicture = failure === 'oversized'
  changeBuild = failure === 'build changed'
  const result = await edit()
  expect(result).toMatchObject({ applied: true, undo: { content: 'Text("Old")', base_sha256: 'h01' } })
  expect('captureError' in result && result.captureError).toContain(failure === 'oversized' ? '2 MiB' : 'Build changed')
})

it('keeps live writes bound to their requested SHA even with a replay origin', async () => {
  const before = await read() // drain any retained viewer replay from the preceding test
  posted = []
  await expect(edit({ baseSha256: 'stale', replayBaseSha256: before.source.sha256 })).rejects.toThrow('Source changed')
  expect(posted.some((m) => m.type === 'host:applySource')).toBe(false)
})
