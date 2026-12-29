import express from 'express'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { get, type IncomingHttpHeaders } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { clientAssets } from '../server/clientAssets.ts'

const client = Buffer.from('console.log("canvas");\n'.repeat(1500))
const bundle = '/assets/index-jtVsCAwz.js'
const dir = await mkdtemp(join(tmpdir(), 'doop-client-assets-'))
const app = express()
app.use('/assets', clientAssets(dir))
const server = app.listen(0, '127.0.0.1')

beforeAll(async () => {
  if (!server.listening) await once(server, 'listening')
  await mkdir(join(dir, 'assets'))
  await writeFile(join(dir, bundle), client)
  await writeFile(join(dir, 'assets', 'index.js'), client)
})

afterAll(async () => {
  server.close()
  await rm(dir, { recursive: true, force: true })
})

function request(path: string, headers: Record<string, string> = {}) {
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server is not listening')
  return new Promise<{ status: number | undefined; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    get({ host: '127.0.0.1', port: address.port, path, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
      res.on('error', reject)
    }).on('error', reject)
  })
}

it('compresses the browser bundle when accepted and caches content-hashed URLs', async () => {
  const br = await request(bundle, { 'Accept-Encoding': 'br' })
  expect(br.status).toBe(200)
  expect(br.headers['content-encoding']).toBe('br')
  expect(br.headers.vary).toMatch(/\bAccept-Encoding\b/i)
  expect(br.headers['cache-control']).toBe('public, max-age=31536000, immutable')
  expect(br.body.length).toBeLessThan(client.length)
  expect(brotliDecompressSync(br.body)).toEqual(client)

  const gzip = await request(bundle, { 'Accept-Encoding': 'gzip' })
  expect(gzip.headers['content-encoding']).toBe('gzip')
  expect(gunzipSync(gzip.body)).toEqual(client)

  const identity = await request(bundle)
  expect(identity.headers['content-encoding']).toBeUndefined()
  expect(identity.headers.vary).toMatch(/\bAccept-Encoding\b/i)
  expect(identity.body).toEqual(client)
})

it('keeps range requests and revalidation working', async () => {
  const plain = await request('/assets/index.js')
  expect(plain.headers['cache-control']).toBe('public, max-age=0')
  const range = await request(bundle, { 'Accept-Encoding': 'br', Range: 'bytes=0-5' })
  expect(range.status).toBe(206)
  expect(range.headers['content-encoding']).toBeUndefined()
  expect(range.body).toEqual(client.subarray(0, 6))

  const first = await request(bundle)
  const revalidated = await request(bundle, { 'If-None-Match': first.headers.etag ?? '' })
  expect(revalidated.status).toBe(304)
  expect(revalidated.headers.vary).toMatch(/\bAccept-Encoding\b/i)
  expect(revalidated.body.length).toBe(0)
})
