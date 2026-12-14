import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'

/* CHE-7083: a paste or duplicate that names `copiedFrom` carries the source page's writers into the new page, and
   survives a restart. A source the caller cannot read, or a malformed list, is refused. */
async function ledger(server: Server, canvasId: string) {
  await server.stopped
  const client = new PGlite(path.join(server.dataDir, 'data', 'pg'))
  try {
    const result = await client.query<{ page_id: string; kind: string; source: string; source_page_id: string }>(
      'select page_id, kind, source, source_page_id from page_authors where canvas_id = $1 order by source, source_page_id',
      [canvasId],
    )
    return result.rows
  } finally {
    await client.close()
  }
}

it('POST frames with copiedFrom writes copy rows; a bad or unreadable source is refused', async () => {
  const server = await startServer()
  try {
    const owner = await new Client(server).signUp('copy-owner@test.dev', 'Copy Owner')
    const stranger = await new Client(server).signUp('copy-stranger@test.dev', 'Stranger')
    const source = await (await owner.post('/api/canvases', { name: 'Source' })).json()
    const target = await (await owner.post('/api/canvases', { name: 'Target' })).json()
    const other = await (await stranger.post('/api/canvases', { name: 'Theirs' })).json()
    const sourcePage = source.pages[0].id as string
    expect((await owner.post(`/api/canvases/${source.id}/frames`, { name: 'S', html: '<p>s</p>' })).status).toBe(200)

    const pasted = await owner.post(`/api/canvases/${target.id}/frames`, {
      name: 'Pasted',
      html: '<p>s</p>',
      copiedFrom: [{ canvasId: source.id, pageId: sourcePage }],
    })
    expect(pasted.status).toBe(200)

    for (const copiedFrom of ['nope', [{ canvasId: source.id }], Array.from({ length: 101 }, () => ({}))]) {
      const refused = await owner.post(`/api/canvases/${target.id}/frames`, { name: 'x', html: '<p/>', copiedFrom })
      expect(refused.status).toBe(400)
    }
    /* a source that is gone, a page that is gone, and a canvas the caller cannot read are all the same 400 */
    for (const copiedFrom of [
      [{ canvasId: 'no-such-canvas', pageId: sourcePage }],
      [{ canvasId: source.id, pageId: 'no-such-page' }],
      [
        { canvasId: source.id, pageId: sourcePage },
        { canvasId: other.id, pageId: other.pages[0].id },
      ],
    ]) {
      const refused = await owner.post(`/api/canvases/${target.id}/frames`, { name: 'x', html: '<p/>', copiedFrom })
      expect(refused.status).toBe(400)
    }

    server.stop({ keepData: true })
    const rows = await ledger(server, target.id)
    expect(rows).toMatchObject([
      { kind: 'user', source: 'copy', source_page_id: sourcePage },
      { kind: 'user', source: 'write', source_page_id: '' },
    ])
  } finally {
    server.stop()
  }
}, 60_000)

/* a signed-in user is named in the ledger: two users never collapse into one anonymous "user" writer */
it('duplicate, paste and both restores record the signed-in user id, not an anonymous user', async () => {
  const server = await startServer()
  try {
    const owner = await new Client(server).signUp('ledger-owner@test.dev', 'Ledger Owner')
    const bob = await new Client(server).signUp('ledger-bob@test.dev', 'Ledger Bob')
    const idOf = async (c: Client) =>
      ((await (await c.get('/api/auth/get-session')).json()) as { user: { id: string } }).user.id
    const [ownerId, bobId] = [await idOf(owner), await idOf(bob)]
    expect(ownerId).not.toBe(bobId)

    const canvas = await (await owner.post('/api/canvases', { name: 'Shared' })).json()
    expect((await owner.patch(`/api/canvases/${canvas.id}`, { linkAccess: 'edit' })).status).toBe(200)
    const pages = ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id, name: id }))
    expect((await owner.put(`/api/canvases/${canvas.id}/pages`, { pages, expectedPages: canvas.pages })).status).toBe(
      200,
    )
    const framesUrl = `/api/canvases/${canvas.id}/frames`
    const kept = await (await owner.post(framesUrl, { name: 'F', pageId: 'p1', html: '<p>f</p>' })).json()
    const gone = await (await owner.post(framesUrl, { name: 'G', pageId: 'p3', html: '<p>g</p>' })).json()
    expect((await owner.delete(`/api/frames/${gone.id}`)).status).toBe(200)
    /* p3 is deleted frames first, then the page; p4 is deleted empty */
    const remaining = pages.filter((p) => p.id !== 'p3' && p.id !== 'p4')
    const current = await (await owner.get(`/api/canvases/${canvas.id}`)).json()
    expect(
      (await owner.put(`/api/canvases/${canvas.id}/pages`, { pages: remaining, expectedPages: current.pages })).status,
    ).toBe(200)

    /* bob: duplicate p1, paste onto p2, restore the frame of p1 he did not delete, restore both deleted pages */
    const dup = await bob.post(`/api/canvases/${canvas.id}/pages/p1/duplicate`)
    expect(dup.status).toBe(200)
    const copyPage = (await dup.json()).page.id as string
    expect(
      (
        await bob.post(framesUrl, {
          name: 'P',
          pageId: 'p2',
          html: '<p/>',
          copiedFrom: [{ canvasId: canvas.id, pageId: 'p1' }],
        })
      ).status,
    ).toBe(200)
    expect((await owner.delete(`/api/frames/${kept.id}`)).status).toBe(200)
    expect((await bob.post(`/api/frames/${kept.id}/restore`)).status).toBe(200)
    expect((await bob.post(`/api/canvases/${canvas.id}/pages/p3/restore`)).status).toBe(200)
    expect((await bob.post(`/api/canvases/${canvas.id}/pages/p4/restore`)).status).toBe(200)

    server.stop({ keepData: true })
    await server.stopped
    const client = new PGlite(path.join(server.dataDir, 'data', 'pg'))
    try {
      const { rows } = await client.query<{ page_id: string; user_id: string; source: string }>(
        `select page_id, user_id, source from page_authors where canvas_id = $1 and kind = 'user' order by page_id, user_id`,
        [canvas.id],
      )
      const has = (pageId: string, userId: string, source: string) =>
        rows.some((r) => r.page_id === pageId && r.user_id === userId && r.source === source)
      /* the delete is not under test: its writer row stays as it was */
      const copied = rows.filter((r) => [copyPage, 'p2', 'p4'].includes(r.page_id))
      expect(copied.length).toBeGreaterThan(0)
      expect(copied.every((r) => r.user_id !== '')).toBe(true)
      expect(has(copyPage, ownerId, 'copy')).toBe(true) /* the duplicate inherits the owner's row */
      expect(has(copyPage, bobId, 'write')).toBe(true) /* and adds bob, by id */
      expect(has('p2', ownerId, 'copy')).toBe(true)
      expect(has('p2', bobId, 'write')).toBe(true)
      expect(has('p1', bobId, 'write')).toBe(true) /* the frame restore */
      expect(has('p3', bobId, 'write')).toBe(true) /* the page restore with its frame */
      expect(has('p4', bobId, 'write')).toBe(true) /* the empty page restore */
    } finally {
      await client.close()
    }
  } finally {
    server.stop()
  }
}, 90_000)
