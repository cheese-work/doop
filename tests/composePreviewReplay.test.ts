// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest'
import { composePreviews, retainComposePreview } from '../server/composeAgent'
import { runComposeCommand, syncComposePreview } from '../src/lib/composeAgent'
import {
  applyMountMessage,
  emptyMountState,
  registerMountWindow,
  resetMountBridgeForTests,
  type HostToMount,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'

const url = '/api/mounts/apps/test/main/?screen=Home'
let frameId: string
let nextFrame = 0
let files: Record<string, string>
let applied: string[]
let mountWindow: Window
const sha = (file: string, content: string) => file + ':' + content
const command = (filePath: string, before: string, content: string, id: string) => ({
  frameId,
  url,
  filePath,
  content,
  baseSha256: sha(filePath, before),
  replay: true,
  buildId: 'build1',
  previewId: id,
})
const history = () => [
  command('Home.kt', 'old', 'first', '1'),
  command('Home.kt', 'first', 'second', '2'),
  command('Other.kt', 'old', 'other', '3'),
  command('Home.kt', 'second', 'first', '4'), // inverse edit, not a duplicate of edit 1
]
const ready = (value: boolean) => useStore.getState().patchMountFrame(frameId, { ready: value })
beforeEach(() => {
  resetMountBridgeForTests()
  frameId = 'replay-' + ++nextFrame
  files = { 'Home.kt': 'old', 'Other.kt': 'old' }
  applied = []
  useStore.setState({ mountFrames: { [frameId]: { ...emptyMountState(url), ready: true, buildId: 'build1' } } })
  mountWindow = {
    postMessage(m: HostToMount) {
      // Real transport replies are asynchronous; concurrent source reads must not race applies.
      queueMicrotask(() => {
        if (m.type === 'host:captureSnapshot') {
          applyMountMessage(frameId, { type: 'mount:snapshotError', reqId: m.reqId, message: 'no surface' })
          return
        }
        if (m.type !== 'host:requestSource' && m.type !== 'host:applySource') return
        const filePath = m.filePath ?? 'Home.kt'
        const current = files[filePath]
        if (current === undefined) throw new Error('Unknown test file: ' + filePath)
        if (m.type === 'host:requestSource') {
          applyMountMessage(frameId, {
            type: 'mount:source',
            reqId: m.reqId,
            filePath,
            content: current,
            sha256: sha(filePath, current),
            readOnly: false,
            language: 'kotlin',
            highlightLine: null,
          })
        } else if (m.baseSha256 === sha(filePath, current)) {
          files[filePath] = m.content
          applied.push(filePath + ':' + m.content)
          applyMountMessage(frameId, {
            type: 'mount:sourceApplied',
            reqId: m.reqId,
            filePath,
            sha256: sha(filePath, m.content),
          })
        } else {
          applyMountMessage(frameId, { type: 'mount:sourceError', reqId: m.reqId, filePath, message: 'STALE_SOURCE' })
        }
      })
    },
  } as unknown as Window
  registerMountWindow(frameId, mountWindow)
})

it('retains all edits received before ready and replays them in order, including another file and undo', async () => {
  const commands = history()
  ready(false)
  await Promise.all(commands.map(syncComposePreview))
  expect(applied).toEqual([])
  ready(true)
  await syncComposePreview(commands.at(-1)!) // drain the readiness replay queue
  expect(applied).toEqual(['Home.kt:first', 'Home.kt:second', 'Other.kt:other', 'Home.kt:first'])
  expect(files).toEqual({ 'Home.kt': 'first', 'Other.kt': 'other' })
})

it('serializes live arrivals and restores the whole history after iframe reload without duplicating delivery', async () => {
  const commands = history()
  await Promise.all(commands.map(syncComposePreview))
  expect(applied).toEqual(['Home.kt:first', 'Home.kt:second', 'Other.kt:other', 'Home.kt:first'])
  // Repeated init messages must not append the same history a second time.
  await Promise.all(commands.map(syncComposePreview))
  ready(false)
  files = { 'Home.kt': 'old', 'Other.kt': 'old' }
  applied = []
  ready(true)
  await syncComposePreview(commands.at(-1)!)
  expect(applied).toEqual(['Home.kt:first', 'Home.kt:second', 'Other.kt:other', 'Home.kt:first'])
})

it('preserves a newer human edit on reload while restoring accepted edits in a second file', async () => {
  const commands = history()
  for (const c of commands) await syncComposePreview(c)
  ready(false)
  files = { 'Home.kt': 'human-newer', 'Other.kt': 'old' }
  applied = []
  ready(true)
  await syncComposePreview(commands.at(-1)!)
  expect(files).toEqual({ 'Home.kt': 'human-newer', 'Other.kt': 'other' })
  expect(applied).toEqual(['Other.kt:other'])
})

it('canvas B can reclaim cold canvas A frames while A recent edits still replay through the mount', async () => {
  try {
    for (let i = 0; i < 99; i++) retainComposePreview({ frameId: 'cold-A-' + i, url, content: 'cold' })
    const commands = history()
    for (const c of commands) retainComposePreview(c)
    retainComposePreview({ frameId: 'canvas-B', url, content: 'accepted' })
    expect(composePreviews.size).toBe(100)
    expect(composePreviews.has('cold-A-0')).toBe(false)
    expect(composePreviews.get('canvas-B')?.[0]?.content).toBe('accepted')
    await Promise.all(composePreviews.get(frameId)!.map(syncComposePreview))
    expect(applied).toEqual(['Home.kt:first', 'Home.kt:second', 'Other.kt:other', 'Home.kt:first'])
    expect(files).toEqual({ 'Home.kt': 'first', 'Other.kt': 'other' })
  } finally {
    composePreviews.clear()
  }
})

it('replays the next edit after its frame was evicted, including undo and human-edit protection', async () => {
  try {
    const commands = history()
    for (const c of commands) {
      retainComposePreview(c)
      await syncComposePreview(c)
    }
    for (let i = 0; i < 100; i++) retainComposePreview({ frameId: 'evict-' + i, url, content: 'cold' })
    expect(composePreviews.has(frameId)).toBe(false)
    // No snapshot transport here: confirmed Apply still supplies a replay base if capture fails.
    const next = command('Home.kt', 'first', 'after-eviction', 'after-eviction')
    const receipt = await runComposeCommand({ ...next, replay: false })
    const checkpoint = {
      ...next,
      ...('replayBaseSha256' in receipt ? { replayBaseSha256: receipt.replayBaseSha256 as string } : {}),
    }
    retainComposePreview(checkpoint)
    expect(files['Home.kt']).toBe('after-eviction')
    // A fresh viewer's source starts at the original build, without the evicted prefix.
    frameId = 'fresh-' + frameId
    useStore.setState({ mountFrames: { [frameId]: { ...emptyMountState(url), ready: true, buildId: 'build1' } } })
    registerMountWindow(frameId, mountWindow)
    files = { 'Home.kt': 'old', 'Other.kt': 'old' }
    checkpoint.frameId = frameId
    await syncComposePreview(checkpoint)
    expect(files['Home.kt']).toBe('after-eviction')
    const inverse = command('Home.kt', 'after-eviction', 'first', 'inverse-after-eviction')
    await syncComposePreview(inverse)
    expect(files['Home.kt']).toBe('first')
    files['Home.kt'] = 'human-newer'
    await syncComposePreview({ ...checkpoint, previewId: 'another-delivery' })
    expect(files['Home.kt']).toBe('human-newer')
  } finally {
    composePreviews.clear()
  }
})
