import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { guideFor } from '../server/guide.ts'
import { buildMcpServer } from '../server/mcp.ts'
import { store } from '../server/store.ts'
import type { Frame } from '../shared/types.ts'

vi.mock('../server/accessReads.ts', () => import('./memoryAccess.ts'))

vi.mock('../server/db/persist.ts', () => ({
  appendPageAuthor: () => {},
  inheritedAuthors: () => [],
  saveCanvas: () => {},
  saveFrame: () => {},
  saveActivity: () => {},
}))

const frame: Frame = {
  id: 'access-frame',
  canvasId: 'access-canvas',
  name: 'Export',
  html: '<html><body><p data-doop-id="card01">Hello</p></body></html>',
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'owner',
}
const server = buildMcpServer('Owner', 'owner')
const client = new Client({ name: 'export-access-test', version: '1.0.0' })

beforeAll(async () => {
  vi.spyOn(store, 'getFrame').mockReturnValue(frame)
  vi.spyOn(store, 'getCanvas').mockReturnValue({
    id: frame.canvasId,
    name: 'Exports',
    ownerId: 'owner',
    frames: [frame],
    createdAt: 0,
    updatedAt: 0,
  })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(b)
  await client.connect(a)
})

afterAll(async () => {
  await client.close()
  await server.close()
  vi.restoreAllMocks()
})

function expectAccessGuidance(text: string) {
  expect(text).toMatch(/Access sign-in/i)
  expect(text).toMatch(/same path on the Doop host you connected to/i)
  expect(text).not.toMatch(/no auth needed|hotlink|public URLs?/i)
}

describe('export access guidance (RC-448)', () => {
  it.each(['export_frame', 'export_layer'])('%s describes access in its tool', async (name) => {
    const { tools } = await client.listTools()
    expectAccessGuidance(tools.find((tool) => tool.name === name)?.description ?? '')
  })

  it.each(['export_frame', 'export_layer'])('%s describes access in its result', async (name) => {
    for (const format of ['png', 'jpg']) {
      const result = await client.callTool({
        name,
        arguments: { frame_id: frame.id, format, ...(name === 'export_layer' ? { element_id: 'card01' } : {}) },
      })
      expect(result.isError).toBeFalsy()
      const content = result.content as { type: string; text: string }[]
      const out = JSON.parse(content[0]!.text) as { note: string; image_url: string; download_url: string }
      expectAccessGuidance(out.note)
      expect(new URL(out.image_url).pathname).toBe(`/i/${frame.id}.${format}`)
      expect(out.download_url).toBe(`${out.image_url}&download`)
    }
  })

  it('explains browser sign-in and script downloads in the export guide', () => {
    expectAccessGuidance(guideFor('export'))
  })
})
