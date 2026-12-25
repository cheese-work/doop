import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startServer, type Server } from './harness'

/* CHE-13222: a page, signed in or a share-link guest, learns which origins serve this instance's assets without a
   session: GET /api/asset-origins is public. */
describe('GET /api/asset-origins', () => {
  let server: Server
  beforeAll(async () => {
    server = await startServer({
      BETTER_AUTH_URL: 'http://127.0.0.1:4999',
      TRUSTED_ORIGINS: 'https://doop.example.dev,https://doop.example.dev/,not a url',
    })
  }, 120_000)
  afterAll(() => server?.stop())

  it('lists BETTER_AUTH_URL and the trusted origins once, with no session', async () => {
    const res = await fetch(`${server.base}/api/asset-origins`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ assetOrigins: ['http://127.0.0.1:4999', 'https://doop.example.dev'] })
  })
})
