import { beforeAll, expect, it, vi } from 'vitest'
import type { drizzle as pgliteDrizzle } from 'drizzle-orm/pglite'
import { db } from '../server/db/index.ts'
import { askPairs, canvases } from '../server/db/schema.ts'
import { readPictures, savePictures } from '../server/askPairs.ts'
vi.mock('../server/db/index.ts', async () => {
  const { PGlite } = await import('@electric-sql/pglite')
  const { drizzle } = await import('drizzle-orm/pglite')
  const schema = await import('../server/db/schema.ts')
  return { db: drizzle(new PGlite(), { schema }) }
})
beforeAll(async () => {
  const { migrate } = await import('drizzle-orm/pglite/migrator')
  await migrate(db as unknown as ReturnType<typeof pgliteDrizzle>, { migrationsFolder: 'server/db/migrations' })
}, 30000)
it('keeps newest 100 within 30 days and cascades canvas deletion', async () => {
  await db.insert(canvases).values({ id: 'c', name: 'test', createdAt: 1, updatedAt: 1 })
  const bounds = { x: 1, y: 2, width: 3, height: 4 }
  const png = Buffer.from('png')
  const now = Date.now()
  await db.insert(askPairs).values(
    Array.from({ length: 102 }, (_, i) => ({
      id: String(i),
      canvasId: 'c',
      takenAt: i ? now - 102 + i : 1,
      bounds: [bounds, bounds],
      before: png,
      after: png,
    })),
  )
  expect(await readPictures('c', '0')).toBeNull()
  await savePictures('c', '102', { before: { bounds, png }, after: { bounds, png } }, now)
  expect(await db.select().from(askPairs)).toHaveLength(100)
  expect(await readPictures('c', '2')).toBeNull()
  expect(await readPictures('c', '3')).toBeTruthy()
  await db.delete(canvases)
  expect(await db.select().from(askPairs)).toHaveLength(0)
})
