import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'
import type { CommentAnnotation, ElementComment } from '../shared/types.ts'
import { FRAME_COMMENT_SELECTOR } from '../shared/comments.ts'
import { commentPayload } from '../src/lib/commentPayload.ts'
import { resolveAnnotation } from '../src/lib/mountAnnotations.ts'
import type { MountNode } from '../src/lib/neutralMountBridge.ts'

/* CHE-12867: a rectangle / arrow / layer annotation survives the REST write, the
   PGlite column and a server reboot, reaches Claude Desktop through MCP
   get_comments verbatim, and a malformed one is refused, never stored. */

const REF = {
  file: 'ui/Buttons.kt',
  line: 42,
  composable: 'PrimaryButton',
  nodeId: 'n-button',
  boundsPx: { left: 20, top: 100, right: 220, bottom: 148 },
  imageWidthPx: 400,
  imageHeightPx: 800,
}
const LAYER: CommentAnnotation = {
  kind: 'layer',
  nodeId: 'n-button',
  label: 'PrimaryButton',
  bounds: { x: 20, y: 100, width: 200, height: 48 },
  sourceRef: REF,
}
const RECT: CommentAnnotation = {
  kind: 'rect',
  rect: { x: 0, y: 90, width: 60, height: 30 },
  overlappingNodes: [{ nodeId: 'n-button', name: 'PrimaryButton', sourceRef: REF }],
}
const ARROW: CommentAnnotation = {
  kind: 'arrow',
  from: { x: 300, y: 400 },
  to: { x: 30, y: 110 },
  targetNode: { nodeId: 'n-button', name: 'PrimaryButton', sourceRef: REF },
}

const BUTTON_NODE: MountNode = {
  id: 'n-button',
  name: 'PrimaryButton',
  kind: 'Composable',
  bounds: { x: 20, y: 100, width: 200, height: 48 },
  ownership: 'LOCAL',
  usedInCount: 1,
  props: {},
  children: [],
  sourceRef: 'ui/Buttons.kt:42',
}

async function mcp(base: string, bearer: string, args: Record<string, unknown>) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${bearer}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_comments', arguments: args },
    }),
  })
  const text = await res.text()
  const data = text.startsWith('{') ? text : (text.split('\n').find((l) => l.startsWith('data: ')) ?? '').slice(6)
  const body = JSON.parse(data) as { result?: { content?: { type: string; text?: string }[]; isError?: boolean } }
  return JSON.parse(body.result?.content?.find((b) => b.type === 'text')?.text ?? '[]') as ElementComment[]
}

describe('mount annotations: REST → PGlite → MCP', () => {
  let server: Server
  let owner: Client
  let canvasId = ''
  let frameId = ''
  let key = ''

  beforeAll(async () => {
    server = await startServer()
    owner = new Client(server)
    await owner.signUp('annotator@test.dev', 'Annotator')
    canvasId = ((await (await owner.post('/api/canvases', { name: 'Mounted app' })).json()) as { id: string }).id
    frameId = (
      (await (
        await owner.post(`/api/canvases/${canvasId}/frames`, {
          name: 'Home',
          html: '<p>x</p>',
          x: 0,
          y: 0,
          width: 400,
          height: 800,
        })
      ).json()) as { id: string }
    ).id
    key = ((await (await owner.post('/api/agent-keys', { name: 'claude-desktop' })).json()) as { secret: string })
      .secret
  }, 70_000)

  afterAll(() => server?.stop())

  it('stores all three kinds, refuses a malformed one, and reads them back after a reboot', async () => {
    const bad = await owner.post(`/api/frames/${frameId}/comments`, {
      text: 'bad',
      x: 1,
      y: 1,
      annotation: { kind: 'arrow', from: { x: 0, y: 0 } },
    })
    expect(bad.status).toBe(400)

    const ids: Record<string, string> = {}
    for (const [name, annotation] of [
      ['layer', LAYER],
      ['rect', RECT],
      ['arrow', ARROW],
    ] as const) {
      const res = await owner.post(`/api/frames/${frameId}/comments`, {
        text: `${name} note`,
        x: 10,
        y: 20,
        annotation,
      })
      expect(res.status).toBe(200)
      const created = (await res.json()) as ElementComment
      expect(created.annotation).toEqual(annotation)
      ids[name] = created.id
    }
    const plain = (await (
      await owner.post(`/api/frames/${frameId}/comments`, { text: 'plain', x: 5, y: 5 })
    ).json()) as ElementComment
    expect(plain.annotation).toBeUndefined()

    const dataDir = server.dataDir
    server.stop({ keepData: true })
    await server.stopped
    server = await startServer({}, dataDir)

    const comments = await mcp(server.base, key, { canvas_id: canvasId, frame_id: frameId })
    const byId = new Map(comments.map((c) => [c.id, c]))
    expect(byId.get(ids.layer!)?.annotation).toEqual(LAYER)
    expect(byId.get(ids.rect!)?.annotation).toEqual(RECT)
    expect(byId.get(ids.arrow!)?.annotation).toEqual(ARROW)
    expect(byId.get(plain.id)?.annotation).toBeUndefined()
  }, 90_000)

  it("keeps a mounted layer's selector, snippet and annotation together, from the UI payload to MCP", async () => {
    /* what the Comment tool sends for a click on the button, built by the same code the UI runs */
    const draft = resolveAnnotation({ kind: 'layer', at: { x: 30, y: 110 } }, [BUTTON_NODE], {
      width: 400,
      height: 800,
    })
    const annotation = draft.annotation!
    const payload = commentPayload(
      {
        selector: FRAME_COMMENT_SELECTOR,
        snippet: draft.snippet,
        rect: { x: draft.point.x, y: draft.point.y },
        point: draft.point,
        sourceRef: annotation.kind === 'layer' ? annotation.sourceRef : undefined,
        annotation,
      },
      'taller',
    )
    const res = await owner.post(`/api/frames/${frameId}/comments`, payload)
    expect(res.status).toBe(200)
    const created = (await res.json()) as ElementComment
    const read = (await mcp(server.base, key, { canvas_id: canvasId, frame_id: frameId })).find(
      (c) => c.id === created.id,
    )
    for (const c of [created, read]) {
      expect(c?.snippet).toBe('ui/Buttons.kt:42')
      expect(c?.sourceRef).toMatchObject({ file: 'ui/Buttons.kt', line: 42, selector: 'mount:n-button' })
      expect(c?.annotation).toMatchObject({
        kind: 'layer',
        nodeId: 'n-button',
        sourceRef: { selector: 'mount:n-button' },
      })
      expect([c?.x, c?.y]).toEqual([30, 110])
    }
  }, 60_000)

  it('gives a layer, a box and an arrow on one layer the same sourceRef and node-path selector, in Vietnamese too (CHE-13187)', async () => {
    const text = 'Màu nút này quá nhạt'
    const cta: MountNode = {
      ...BUTTON_NODE,
      id: 'cta',
      name: 'CtaButton',
      sourceRef: 'SampleScreen.kt:36',
      bounds: { x: 20, y: 100, width: 200, height: 48 },
    }
    const card: MountNode = {
      ...BUTTON_NODE,
      id: 'card',
      name: 'Card',
      sourceRef: 'SampleScreen.kt:30',
      bounds: { x: 10, y: 80, width: 380, height: 200 },
      children: [cta],
    }
    const tree: MountNode[] = [
      {
        ...BUTTON_NODE,
        id: 'root',
        name: 'Screen',
        sourceRef: 'SampleScreen.kt:20',
        bounds: { x: 0, y: 0, width: 400, height: 800 },
        children: [card],
      },
    ]
    const frame = { width: 400, height: 800 }
    const gestures = [
      { kind: 'layer', at: { x: 30, y: 110 } },
      { kind: 'rect', rect: { x: 18, y: 98, width: 206, height: 52 } },
      { kind: 'arrow', from: { x: 300, y: 400 }, to: { x: 30, y: 110 } },
    ] as const
    const ids: string[] = []
    for (const gesture of gestures) {
      const draft = resolveAnnotation(gesture, tree, frame)
      const payload = commentPayload(
        {
          selector: FRAME_COMMENT_SELECTOR,
          pinSelector: draft.selector,
          snippet: draft.snippet,
          rect: { x: draft.point.x, y: draft.point.y },
          point: draft.point,
          sourceRef: draft.sourceRef,
          annotation: draft.annotation,
        },
        text,
      )
      expect(payload.selector).toBe('mount:root > card > cta')
      const res = await owner.post(`/api/frames/${frameId}/comments`, payload)
      expect(res.status).toBe(200)
      ids.push(((await res.json()) as ElementComment).id)
    }
    const read = await mcp(server.base, key, { canvas_id: canvasId, frame_id: frameId })
    for (const id of ids) {
      const c = read.find((r) => r.id === id)
      expect(c?.text).toBe(text)
      expect(c?.sourceRef).toMatchObject({ file: 'SampleScreen.kt', line: 36, nodeId: 'cta', selector: 'mount:cta' })
    }
  }, 60_000)

  it('keeps the last sourceRef of a box over 150 layers from REST to MCP', async () => {
    const overlappingNodes = Array.from({ length: 150 }, (_, i) => ({
      nodeId: `n-${i}`,
      name: `Item${i}`,
      sourceRef: { ...REF, line: i + 1, nodeId: `n-${i}` },
    }))
    const annotation: CommentAnnotation = {
      kind: 'rect',
      rect: { x: 0, y: 0, width: 400, height: 800 },
      overlappingNodes,
    }
    const res = await owner.post(`/api/frames/${frameId}/comments`, { text: 'whole screen', x: 0, y: 0, annotation })
    expect(res.status).toBe(200)
    const created = (await res.json()) as ElementComment
    const read = (await mcp(server.base, key, { canvas_id: canvasId, frame_id: frameId })).find(
      (c) => c.id === created.id,
    )
    const annotation_ = read?.annotation as Extract<CommentAnnotation, { kind: 'rect' }>
    const nodes = annotation_.overlappingNodes
    expect(nodes).toHaveLength(150)
    expect(nodes.at(-1)?.sourceRef?.line).toBe(150)
    const tooMany = {
      ...annotation,
      overlappingNodes: Array.from({ length: 5001 }, (_, i) => ({ nodeId: `n${i}`, name: 'N' })),
    }
    expect(
      (await owner.post(`/api/frames/${frameId}/comments`, { text: 'too many', x: 0, y: 0, annotation: tooMany }))
        .status,
    ).toBe(400)
  }, 60_000)
})
