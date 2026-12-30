import { MAX_LIVE_MOUNTS } from './frameCulling'
import { isConstrainedWebKit } from './layoutZoom'
import { mountSnapshotKey, setDecodedSnapshot } from './mountKeepAlive'
import { wakeMount } from './mountWake'
import { currentPageCanvas } from './pages'
import { detectMountUrl } from '../../shared/mountApps'
import { mountBuildsRead } from './mountPagePool'
import { mountMetaUrl } from './mountBuild'
import { requestAgentMount, requestMountSnapshot, sendToMount } from './neutralMountBridge'
import { useStore } from './store'
import type { ComposeCommand } from '../../shared/composeAgent'
// Serialize both editor requests and viewer replay through the same mount transport.
const pending = new Map<string, Promise<unknown>>()
export function runComposeCommand(command: ComposeCommand, checkRequest?: () => void) {
  const task = (pending.get(command.frameId) ?? Promise.resolve())
    .catch(() => {})
    .then(() => {
      checkRequest?.()
      return executeComposeCommand(command, checkRequest)
    })
  pending.set(command.frameId, task)
  void task
    .finally(() => {
      if (pending.get(command.frameId) === task) pending.delete(command.frameId)
    })
    .catch(() => {})
  return task
}
function readyMount({ frameId, url }: ComposeCommand) {
  const state = useStore.getState().mountFrames[frameId]
  const buildId = state?.buildId ?? mountBuildsRead.get(mountMetaUrl(url) ?? '')
  return state?.ready && state.url === url && buildId ? { state, buildId } : null
}

// A cold Wasm mount can take about 20 s. Leave time for the bridge calls
// and capture inside the server's 55 s request window.
const BOOT_TIMEOUT_MS = 25_000
// The first metadata read can set the build id without a store update.
const waitForMountPoll = () => new Promise<void>((resolve) => setTimeout(resolve, 100))

async function waitForReplayBuild(command: ComposeCommand) {
  const deadline = performance.now() + BOOT_TIMEOUT_MS
  // mount:ready queues replay even when the first meta.json is still in flight.
  while (performance.now() < deadline) {
    const mount = readyMount(command)
    if (mount) return mount
    const state = useStore.getState().mountFrames[command.frameId]
    if (!state?.ready || state.url !== command.url) break
    await waitForMountPoll()
  }
  return null
}

// Keep a slot through the reply, since booting another page can evict the request's iframe.
const wakeQueue: symbol[] = []

export async function runComposeRequest(command: ComposeCommand, isCurrentEditor: () => boolean) {
  const deadline = performance.now() + BOOT_TIMEOUT_MS
  const checkRequest = () => {
    if (!isCurrentEditor() || useStore.getState().canvas?.role !== 'edit')
      throw new Error('Editor disconnected or lost edit access; reopen the canvas and retry.')
    const frame = currentPageCanvas()?.frames.find((f) => f.id === command.frameId)
    if (!frame || frame.hidden || detectMountUrl(frame.html) !== command.url)
      throw new Error('Open the page showing this Compose frame in the editor and retry.')
    if (performance.now() >= deadline)
      throw new Error('Compose frame did not become available in time; wait for it to draw and retry.')
  }
  checkRequest()
  if (!readyMount(command) && isConstrainedWebKit())
    throw new Error('Select this Compose frame in the editor and wait for it to draw before retrying.')
  const ticket = Symbol()
  wakeQueue.push(ticket)
  let release: (() => void) | undefined
  try {
    while (wakeQueue.indexOf(ticket) >= MAX_LIVE_MOUNTS) {
      await waitForMountPoll()
      checkRequest()
    }
    release = wakeMount(command.frameId)
    while (!readyMount(command)) {
      await waitForMountPoll()
      checkRequest()
    }
    // Joining the queue after readiness lets that event enqueue any retained
    // preview replay first, so this request sees the accepted source.
    return await runComposeCommand(command, checkRequest)
  } finally {
    release?.()
    wakeQueue.splice(wakeQueue.indexOf(ticket), 1)
  }
}

async function executeComposeCommand(command: ComposeCommand, checkRequest?: () => void) {
  const { frameId, url, filePath, content, baseSha256 } = command
  const mount = readyMount(command) ?? (command.replay ? await waitForReplayBuild(command) : null)
  if (!mount) throw new Error('Open this Compose frame as a signed-in editor and wait for it to draw.')
  const { state, buildId } = mount
  if (state.interact || state.inlineEdit || state.sourceStatus === 'applying')
    throw new Error('Editor is interacting or applying an edit; finish it before retrying.')
  const ask = (type: 'host:requestSource' | 'host:applySource', extra = {}) =>
    requestAgentMount(frameId, { type, reqId: crypto.randomUUID(), filePath, ...extra } as Parameters<
      typeof requestAgentMount
    >[1])
  const before = await ask('host:requestSource')
  if (before.type !== 'mount:source')
    throw new Error('Source unavailable; publish a build with live values and source support.')
  if (filePath && before.filePath !== filePath) throw new Error('Source file changed; read again.')
  let source = before
  if (content !== undefined) {
    if (before.readOnly) throw new Error('This source is read-only; publish a build with live values.')
    if (command.replay && command.buildId !== buildId) return { source: before }
    const markPreview = () =>
      useStore
        .getState()
        .patchMountFrame(frameId, {
          askPreview: command.previewId ? { id: command.previewId, build: buildId } : undefined,
        })
    if (command.replay && before.content === content) {
      markPreview()
      return { source: before }
    }
    const expectedSha = command.replay && command.replayBaseSha256 === before.sha256 ? before.sha256 : baseSha256
    if (expectedSha !== before.sha256) throw new Error('Source changed; read again and rebase the edit.')
    checkRequest?.()
    useStore.getState().patchMountFrame(frameId, { askPreview: undefined })
    const applied = await ask('host:applySource', { content, baseSha256: expectedSha })
    if (applied.type !== 'mount:sourceApplied')
      throw new Error(
        applied.type === 'mount:sourceError'
          ? applied.message + ' Change literals only; structural edits need a build.'
          : 'Apply not confirmed; read before retrying.',
      )
    source = { ...before, content, sha256: applied.sha256 }
    if (useStore.getState().mountFrames[frameId]?.source?.filePath === source.filePath)
      useStore.getState().patchMountFrame(frameId, { source })
    sendToMount(frameId, { type: 'host:requestTree' })
    markPreview()
  }
  if (command.replay) return { source }
  const applied = content !== undefined
  const undo = applied ? { file_path: before.filePath, content: before.content, base_sha256: source.sha256 } : undefined
  // The editor still has its accepted prefix when the server LRU evicts this frame.
  // Only carry its origin forward when the latest accepted content matches the live source.
  const accepted = [...(previews.get(frameId)?.values() ?? [])].filter(
    (c) => c.url === url && c.buildId === buildId && c.filePath === before.filePath,
  )
  const first = accepted[0]
  const replayBaseSha256 =
    accepted.at(-1)?.content === before.content
      ? (first?.replayBaseSha256 ?? first?.baseSha256 ?? before.sha256)
      : before.sha256
  const result = {
    source,
    nodes: command.includeNodes ? state.nodes : undefined,
    buildId,
    applied,
    undo,
    replayBaseSha256,
  }
  try {
    const fresh = await ask('host:requestSource')
    if (fresh.type !== 'mount:source' || fresh.sha256 !== source.sha256) throw new Error('Source changed; read again.')
    result.source = fresh
    const snapshotKey = mountSnapshotKey(frameId)
    const png = await requestMountSnapshot(frameId, 1, 6000, 'fullFrame')
    if (!png) throw new Error('Picture unavailable; retry a read to capture the applied source.')
    const bytes = new Uint8Array(await png.arrayBuffer())
    if (bytes.length > 2 * 1024 * 1024) throw new Error('Picture exceeds 2 MiB; use a smaller frame.')
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    if ((useStore.getState().mountFrames[frameId]?.buildId ?? mountBuildsRead.get(mountMetaUrl(url) ?? '')) !== buildId)
      throw new Error('Build changed; read again.')
    if (applied && checkRequest) await setDecodedSnapshot(frameId, png, snapshotKey, window.devicePixelRatio)
    return { ...result, png: btoa(binary) }
  } catch (error) {
    return { ...result, captureError: String(error) }
  }
}
// IDs deduplicate init/reconnect delivery without collapsing an undo into an earlier edit.
const previews = new Map<string, Map<string, ComposeCommand>>()
export function syncComposePreview(command: ComposeCommand) {
  let history = previews.get(command.frameId)
  const first = history?.values().next().value
  if (first && (first.url !== command.url || first.buildId !== command.buildId)) history = undefined
  if (!history) {
    history = new Map()
    previews.set(command.frameId, history)
  }
  const id = command.previewId ?? JSON.stringify(command)
  if (history.has(id)) return pending.get(command.frameId)?.catch(() => {}) ?? Promise.resolve()
  history.set(id, command)
  if (!useStore.getState().mountFrames[command.frameId]?.ready) return Promise.resolve()
  return runComposeCommand(command).catch(() => {})
}
useStore.subscribe((state, previous) => {
  for (const [id, history] of previews)
    if (
      state.mountFrames[id]?.ready &&
      (!previous.mountFrames[id]?.ready || state.mountFrames[id]?.buildId !== previous.mountFrames[id]?.buildId)
    )
      for (const command of history.values()) void runComposeCommand(command).catch(() => {})
})
