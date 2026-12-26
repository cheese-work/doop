import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot.ts'
import type { Canvas, Frame } from '../shared/types'
import { Client, startServer, type Server } from './harness.ts'

/* A server picture of a frame must show its uploaded /a/ images even when the
   renderer cannot reach the instance's public address (a container, a tailnet
   or an access proxy in front): BETTER_AUTH_URL here resolves nowhere. */

const PUBLIC_URL = 'http://doop.invalid'

let server: Server
let owner: Client
let canvas: Canvas
let asset: string

beforeAll(async () => {
  server = await startServer({ BETTER_AUTH_URL: PUBLIC_URL, TRUSTED_ORIGINS: 'http://doop-alias.invalid' })
  owner = await new Client(server).signUp('uploads-render@test.dev', 'Upload Owner')
  canvas = await (await owner.post('/api/canvases', { name: 'Uploads' })).json()
  const red = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#e11111' } })
    .png()
    .toBuffer()
  const uploaded = await owner.req('/api/me/avatar', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: new Uint8Array(red),
  })
  asset = ((await uploaded.json()) as { image: string }).image
}, 60_000)

afterAll(() => server?.stop())

async function frameShowing(src: string): Promise<Frame> {
  const html = `<!doctype html><html><body style="margin:0;background:#fff">
    <img alt="" src="${src}" style="display:block;width:100px;height:100px"></body></html>`
  const created = await owner.post(`/api/canvases/${canvas.id}/frames`, {
    name: 'Picture',
    html,
    width: 200,
    height: 200,
  })
  return created.json() as Promise<Frame>
}

/** the colour in the middle of the top-left quarter, where the picture sits, and in the empty opposite one */
async function colours(path: string): Promise<{ picture: number[]; page: number[] }> {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`)
  expect(res.status).toBe(200)
  const { data, info } = await sharp(Buffer.from(await res.arrayBuffer()))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const at = (x: number, y: number) => {
    const offset = (Math.floor(info.height * y) * info.width + Math.floor(info.width * x)) * 3
    /* coarse on purpose: a jpeg preview is off by a few levels */
    return [...data.subarray(offset, offset + 3)].map((v) => Math.round(v / 64))
  }
  return { picture: at(0.25, 0.25), page: at(0.75, 0.75) }
}

const SHOWN = { picture: [4, 0, 0], page: [4, 4, 4] }

describe.skipIf(!findBrowserPath())('server pictures of a frame with an uploaded image', () => {
  it('show the image in the png and in the preview', async () => {
    const frame = await frameShowing(asset)
    expect(await colours(`/i/${frame.id}.png`)).toEqual(SHOWN)
    expect(await colours(`/i/${frame.id}.jpg?preview`)).toEqual(SHOWN)
  }, 60_000)

  it('show an image written with another of the instance addresses', async () => {
    const frame = await frameShowing(`http://doop-alias.invalid${asset}`)
    expect(await colours(`/i/${frame.id}.png`)).toEqual(SHOWN)
  }, 60_000)

  it('leave out an upload asked for under the wrong extension', async () => {
    const frame = await frameShowing(asset.replace(/png$/, 'jpg'))
    expect((await colours(`/i/${frame.id}.png`)).picture).toEqual([4, 4, 4])
  }, 60_000)
})
