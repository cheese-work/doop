import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Canvas, Frame } from '../shared/types'
import { buildMcpServer } from '../server/mcp.ts'
import { MountNotRenderableError } from '../server/mountRender.ts'
import { renderFramesPdf } from '../server/pdfExport.ts'
import { getImage } from '../server/previews.ts'
import { inspectFrame, measureContent, freshFrameOverflow, renderFrame } from '../server/screenshot.ts'
import { store } from '../server/store.ts'

/* access reads from the server's memory: there is no database here */
vi.mock('../server/accessReads.ts', () => import('./memoryAccess.ts'))

/* RC-448: the server never loads a mount, so it must refuse a mount frame instead of returning a blank picture.
   No browser needed: the refusal comes before one is asked for. */

/* a blank thumbnail an older build stored for this mount */
vi.mock('../server/storage.ts', async (original) => ({
  ...(await original<typeof import('../server/storage.ts')>()),
  getObject: async () => Buffer.from('blank'),
}))

const ownerId = 'test-owner-id'
const frame = {
  id: 'mount-frame',
  canvasId: 'mount-canvas',
  name: 'Home',
  x: 0,
  y: 0,
  width: 390,
  height: 844,
  html: '<!doctype html><html><head><meta name="doop-extension-mount" content="/api/mounts/apps/a/main/index.html"></head><body></body></html>',
  createdAt: 0,
  updatedAt: 1,
  updatedBy: ownerId,
} as Frame

beforeEach(() => {
  const canvas: Canvas = {
    id: 'mount-canvas',
    ownerId,
    name: 'Mounts',
    frames: [{ ...frame }],
    createdAt: 0,
    updatedAt: 0,
  }
  store.init([canvas])
})

describe('a mount frame on the server', () => {
  it('has no thumbnail: neither a stored blank one nor a browser', async () => {
    const request = { ext: 'jpg' as const, scale: 1, quality: 70, preview: true, ip: 'ip' }
    await expect(getImage(frame, { ...request, isAuthenticated: async () => true })).rejects.toThrow(
      MountNotRenderableError,
    )
  })

  it('is never opened to inspect or measure it', async () => {
    await expect(inspectFrame(frame)).rejects.toThrow(MountNotRenderableError)
    await expect(measureContent(frame, async () => 0)).rejects.toThrow(MountNotRenderableError)
    await expect(freshFrameOverflow(frame)).rejects.toThrow(MountNotRenderableError)
  })

  it('is refused by the renderer, the image URL and the PDF export', async () => {
    await expect(renderFrame(frame)).rejects.toThrow(MountNotRenderableError)
    await expect(renderFramesPdf([frame])).rejects.toThrow(MountNotRenderableError)
    const request = {
      ext: 'png' as const,
      scale: 2,
      quality: 90,
      preview: false,
      ip: 'ip',
      isAuthenticated: async () => true,
    }
    await expect(getImage(frame, request)).rejects.toThrow(MountNotRenderableError)
  })

  it.each([
    ['get_frame_screenshot', {}],
    ['export_frame', {}],
    ['export_frame', { format: 'pdf' }],
    ['export_layer', { selector: 'body' }],
  ])('is an error from %s %j, not a blank success', async (name, args) => {
    const server = buildMcpServer('Test Owner', ownerId)
    const client = new Client({ name: 'mount-export-test', version: '1.0.0' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await server.connect(b)
    await client.connect(a)
    try {
      const result = await client.callTool({ name, arguments: { frame_id: frame.id, agent_name: 'Agent', ...args } })
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain('live mount')
    } finally {
      await client.close()
      await server.close()
    }
  })
})
