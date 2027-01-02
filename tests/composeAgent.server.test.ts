import { afterAll, beforeAll, expect, it } from 'vitest'
import type { ComposeCommand } from '../shared/composeAgent.ts'
import { WebSocket } from 'ws'
import sharp from 'sharp'
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Client, startServer, type Server } from './harness.ts'
import { mountMarkerHtml } from '../shared/mountApps.ts'
let server: Server
const sockets: WebSocket[] = []
const clients: McpClient[] = []
beforeAll(async () => {
  server = await startServer()
}, 70000)
afterAll(async () => {
  for (const ws of sockets) ws.close()
  for (const c of clients) await c.close()
  await server?.stop()
})
async function mcp(owner: Client) {
  const { secret } = await (await owner.post('/api/agent-keys', { name: 'Compose test' })).json()
  const client = new McpClient({ name: 'Codex-test', version: '1' })
  clients.push(client)
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', server.base), {
      requestInit: { headers: { Authorization: 'Bearer ' + secret } },
    }),
  )
  return client
}
async function join(owner: Client, canvasId: string, previews: ComposeCommand[] = []) {
  const ws = new WebSocket('ws://localhost:' + server.port + '/ws', { headers: { Cookie: owner.header() } })
  sockets.push(ws)
  await new Promise<void>((resolve, reject) => {
    ws.once('error', reject)
    ws.on('message', (d) => {
      const message = JSON.parse(String(d))
      if (message.type === 'init') resolve()
      if (message.type === 'compose:sync') previews.push(message.command)
    })
    ws.once('open', () =>
      ws.send(JSON.stringify({ type: 'join', canvasId, clientId: 'same-id', name: '', kind: 'user' })),
    )
  })
  return ws
}
it('MCP uses an editor WebSocket, returns a validated image, attributes the edit and broadcasts to viewers', async () => {
  const owner = await new Client(server).signUp('compose-owner@test.dev', 'Owner')
  const viewer = await new Client(server).signUp('compose-view@test.dev', 'Viewer')
  const canvas = await (await owner.post('/api/canvases', { name: 'Compose' })).json()
  await owner.patch('/api/canvases/' + canvas.id, { linkAccess: 'view' })
  const frame = await (
    await owner.post('/api/canvases/' + canvas.id + '/frames', {
      name: 'Home',
      html: mountMarkerHtml('/api/mounts/apps/sample/main/?screen=Home'),
    })
  ).json()
  const client = await mcp(owner)
  const args = { canvas_id: canvas.id, frame_id: frame.id, agent_name: 'Codex' }
  const noEditor = await client.callTool({ name: 'compose_screen', arguments: args })
  expect(noEditor.isError).toBe(true)
  expect(JSON.stringify(noEditor)).toContain('signed-in editor')
  const observer = await join(viewer, canvas.id)
  const viewerAgent = await mcp(viewer)
  const denied = await viewerAgent.callTool({ name: 'compose_screen', arguments: args })
  expect(denied.isError).toBe(true)
  const editor = await join(owner, canvas.id)
  const png = (
    await sharp({ create: { width: 8, height: 8, channels: 4, background: 'red' } })
      .png()
      .toBuffer()
  ).toString('base64')
  const nodes = Array.from({ length: 500 }, (_, index) => ({ id: index, text: 'Compose node '.repeat(12) }))
  let text = 'old'
  const files: Record<string, string> = { 'Home.kt': 'old', 'Other.kt': 'other-old' }
  let captureMode: 'png' | 'missing' | 'invalid' = 'png'
  let requests = 0
  const broadcasts: unknown[] = []
  const activity: string[] = []
  observer.on('message', (d) => {
    const m = JSON.parse(String(d))
    if (m.type === 'compose:sync') broadcasts.push(m)
  })
  editor.on('message', (d) => {
    const m = JSON.parse(String(d))
    if (m.type === 'activity') activity.push(m.item.message)
    if (m.type !== 'compose:request') return
    requests++
    const filePath = m.command.filePath ?? 'Home.kt'
    const old = files[filePath]
    if (m.command.content !== undefined) files[filePath] = m.command.content
    text = files['Home.kt']!
    const source = { filePath, content: files[filePath], sha256: 'hash-' + files[filePath], readOnly: false }
    // Same claimed client id cannot substitute for the selected connection.
    observer.send(
      JSON.stringify({ type: 'compose:reply', requestId: m.requestId, payload: JSON.stringify({ error: 'forged' }) }),
    )
    editor.send(
      JSON.stringify({
        type: 'compose:reply',
        requestId: m.requestId,
        payload: JSON.stringify({
          source,
          replayBaseSha256: filePath === 'Home.kt' ? 'hash-old' : 'hash-other-old',
          nodes,
          buildId: 'build-one',
          applied: m.command.content !== undefined,
          ...(captureMode === 'missing'
            ? { captureError: 'No surface; retry read.' }
            : { png: captureMode === 'invalid' ? 'iVBORw0KGgo=' : png }),
          ...(m.command.content === undefined
            ? {}
            : { undo: { file_path: filePath, content: old, base_sha256: source.sha256 } }),
        }),
      }),
    )
  })
  const changed = await client.callTool({
    name: 'compose_screen',
    arguments: {
      ...args,
      file_path: 'Home.kt',
      content: 'new',
      base_sha256: 'hash-old',
    },
  })
  expect(changed.isError).not.toBe(true)
  const blocks = changed.content as { type: string; text?: string }[]
  expect(blocks.some((b) => b.type === 'image')).toBe(true)
  const receipt = JSON.parse(blocks.find((b) => b.type === 'text')!.text!)
  expect(receipt.actor.owner).toBe('Owner')
  expect(receipt.undo.content).toBe('old')
  expect(receipt.applyToPictureMs).toBeGreaterThanOrEqual(0)
  expect(requests).toBe(1)
  // A following read is a network barrier, rather than a sleep.
  const read = await client.callTool({ name: 'compose_screen', arguments: args })
  const readText = (read.content as { type: string; text?: string }[]).find((b) => b.type === 'text')!.text!
  expect(readText.length).toBeLessThan(1000)
  expect(JSON.parse(readText)).toMatchObject({ source: { content: 'new', sha256: 'hash-new' } })
  expect(JSON.parse(readText)).not.toHaveProperty('undo')
  expect(JSON.parse(readText)).not.toHaveProperty('nodes')
  const detailed = await client.callTool({ name: 'compose_screen', arguments: { ...args, include_nodes: true } })
  const detailText = (detailed.content as { type: string; text?: string }[]).find((b) => b.type === 'text')!.text!
  expect(JSON.parse(detailText).nodes).toHaveLength(nodes.length)
  expect(broadcasts).toHaveLength(1)
  expect(broadcasts[0]).toMatchObject({ command: { baseSha256: 'hash-old' } })
  for (const failure of ['missing', 'invalid'] as const) {
    captureMode = failure
    const before = text
    const logged = activity.length
    const response = await client.callTool({
      name: 'compose_screen',
      arguments: {
        ...args,
        file_path: 'Home.kt',
        content: failure,
        base_sha256: 'hash-' + before,
      },
    })
    expect(response.isError).not.toBe(true)
    const content = response.content as { type: string; text?: string }[]
    expect(content.some((block) => block.type === 'image')).toBe(false)
    const applied = JSON.parse(content.find((block) => block.type === 'text')!.text!)
    expect(applied).toMatchObject({
      applied: true,
      actor: { owner: 'Owner' },
      undo: { content: before },
      applyToPictureMs: null,
    })
    expect(applied.captureError).toBeTruthy()
    captureMode = 'png'
    await client.callTool({ name: 'compose_screen', arguments: args })
    expect(broadcasts).toHaveLength(failure === 'missing' ? 2 : 3)
    expect(activity).toHaveLength(logged + 1)
    expect(activity.at(-1)).toContain('Compose preview by Owner')
  }
  for (const edit of [
    { file_path: 'Other.kt', content: 'other-new', base_sha256: 'hash-other-old' },
    { file_path: 'Home.kt', content: 'new', base_sha256: 'hash-invalid' }, // undo to first accepted edit
  ]) {
    const result = await client.callTool({ name: 'compose_screen', arguments: { ...args, ...edit } })
    expect(result.isError).not.toBe(true)
  }
  const replay: ComposeCommand[] = []
  const newcomer = await join(viewer, canvas.id, replay)
  // Ping/pong is an ordered WebSocket barrier after init and all replay messages.
  await new Promise<void>((resolve) => {
    newcomer.once('pong', () => resolve())
    newcomer.ping()
  })
  expect(receipt.previewId).toBe(replay[0]?.previewId)
  expect(new Set(replay.map((c) => c.previewId)).size).toBe(5)
  expect(replay.every((c) => c.buildId === 'build-one')).toBe(true)
  expect(replay.at(-1)?.replayBaseSha256).toBe('hash-old')
  expect(replay.map((c) => [c.filePath, c.content, c.baseSha256])).toEqual([
    ['Home.kt', 'new', 'hash-old'],
    ['Home.kt', 'missing', 'hash-new'],
    ['Home.kt', 'invalid', 'hash-missing'],
    ['Other.kt', 'other-new', 'hash-other-old'],
    ['Home.kt', 'new', 'hash-invalid'],
  ])
})
