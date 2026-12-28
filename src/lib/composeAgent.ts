import { mountBuildsRead } from './mountPagePool'
import { mountMetaUrl } from './mountBuild'
import { requestAgentMount, requestMountSnapshot, sendToMount } from './neutralMountBridge'
import { useStore } from './store'
import type { ComposeCommand } from '../../shared/composeAgent'
// Serialize both editor requests and viewer replay through the same mount transport.
const pending = new Map<string, Promise<unknown>>()
export function runComposeCommand(command: ComposeCommand) {
  const task = (pending.get(command.frameId) ?? Promise.resolve())
    .catch(() => {})
    .then(() => executeComposeCommand(command))
  pending.set(command.frameId, task)
  void task
    .finally(() => {
      if (pending.get(command.frameId) === task) pending.delete(command.frameId)
    })
    .catch(() => {})
  return task
}
async function executeComposeCommand(command: ComposeCommand) {
  const { frameId, url, filePath, content, baseSha256 } = command
  const state = useStore.getState().mountFrames[frameId]
  const buildId = state?.buildId ?? mountBuildsRead.get(mountMetaUrl(url) ?? '')
  if (!state?.ready || !buildId || state.url !== url)
    throw new Error('Open this Compose frame as a signed-in editor and wait for it to draw.')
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
    if (command.replay && (command.buildId !== buildId || before.content === content)) return { source: before }
    const expectedSha = command.replay && command.replayBaseSha256 === before.sha256 ? before.sha256 : baseSha256
    if (expectedSha !== before.sha256) throw new Error('Source changed; read again and rebase the edit.')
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
  }
  if (command.replay) return { source }
  const undo = { file_path: before.filePath, content: before.content, base_sha256: source.sha256 }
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
  const result = { source, nodes: state.nodes, buildId, applied: content !== undefined, undo, replayBaseSha256 }
  try {
    const fresh = await ask('host:requestSource')
    if (fresh.type !== 'mount:source' || fresh.sha256 !== source.sha256) throw new Error('Source changed; read again.')
    result.source = fresh
    const png = await requestMountSnapshot(frameId, 1, 6000, 'fullFrame')
    if (!png) throw new Error('Picture unavailable; retry a read to capture the applied source.')
    const bytes = new Uint8Array(await png.arrayBuffer())
    if (bytes.length > 2 * 1024 * 1024) throw new Error('Picture exceeds 2 MiB; use a smaller frame.')
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    if ((useStore.getState().mountFrames[frameId]?.buildId ?? mountBuildsRead.get(mountMetaUrl(url) ?? '')) !== buildId)
      throw new Error('Build changed; read again.')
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
