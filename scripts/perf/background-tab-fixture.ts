/* The canvas and mount host measure-background-tab.ts opens: the shape of the slow canvas, none of its content. */
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { mountAppUrl, mountMarkerHtml } from '../../shared/mountApps.ts'
import type { CanvasExport } from './import-canvas-export.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const INTERACTIVE = 'Interactive app'
const MOUNT_FRAMES = 44

/** Page 1: five 4400x900 image boards, 43 mount screens and one interactive one; Archive: five old boards. */
export function backgroundFixture(assets: string): CanvasExport {
  const board = (b: number) =>
    `<!doctype html><body style="margin:0;display:flex;gap:40px">${Array.from(
      { length: 10 },
      (_, i) => `<img src="${assets}/img/${b * 10 + i}.png" width="393" height="852">`,
    ).join('')}</body>`
  const app = (n: number) => mountMarkerHtml(`${mountAppUrl('fixture', 'main')}?screen=S${n}`)
  const boards = Array.from({ length: 5 }, (_, b) => ({
    pageId: 'p1',
    name: `Board ${b + 1}`,
    x: 0,
    y: b * 1900,
    width: 4400,
    height: 900,
    html: board(b),
  }))
  const screens = Array.from({ length: MOUNT_FRAMES }, (_, n) => ({
    pageId: 'p1',
    name: n === 0 ? INTERACTIVE : `app screen ${n}`,
    x: n === 0 ? -520 : ((n - 1) % 10) * 440,
    y: n === 0 ? 940 : Math.floor((n - 1) / 10) * 1900 + 940,
    width: 393,
    height: 852,
    html: app(n),
  }))
  const archive = boards.map((f, b) => ({ ...f, pageId: 'archive', y: b * 1920, width: 4150, height: 1840 }))
  return {
    id: 'fixture',
    name: 'background tab fixture',
    pages: [
      { id: 'p1', name: 'Page 1' },
      { id: 'archive', name: 'Archive' },
    ],
    frames: [...boards, ...screens, ...archive],
  }
}

function png(width: number, height: number, seed: number): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    let crc = 0xffffffff
    for (const byte of body) crc = table[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = 1 + width * 3
  const pixels = Buffer.alloc(row * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      pixels.set([(x + seed * 5) & 255, (y + seed * 11) & 255, (x ^ y) & 255], y * row + 1 + x * 3)
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  return Buffer.concat([
    signature,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

export async function startMountHost() {
  const page = readFileSync(path.join(ROOT, 'tests', 'fixtures', 'neutralMountPage.html'))
  const images = new Map<string, Buffer>()
  let hits = 0
  const server = createServer((req, res) => {
    const url = req.url ?? '/'
    const image = /^\/img\/(\d+)\.png$/.exec(url)?.[1]
    if (image !== undefined) {
      if (!images.has(image)) images.set(image, png(393, 852, Number(image)))
      return void res.writeHead(200, { 'content-type': 'image/png' }).end(images.get(image))
    }
    hits++
    if (url.split('?')[0]!.endsWith('/meta.json'))
      return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"buildId":"fixture-1"}')
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hits: () => hits,
    close: () => new Promise<void>((resolve) => void server.close(() => resolve())),
  }
}
