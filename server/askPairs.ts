import { and, desc, eq, gt, lte, or, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { db } from './db/index.ts'
import { askPairs as t, canvases } from './db/schema.ts'

const px = z.number().int().nonnegative().max(1000000)
const crop = z.object({
  bounds: z.object({ x: px, y: px, width: px.positive(), height: px.positive() }),
  png: z
    .string()
    .max(682668)
    .base64()
    .transform((s) => Buffer.from(s, 'base64'))
    .refine((b) => b.length <= 512000 && b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))),
})
export const pictures = z.object({ before: crop, after: crop })
const cutoff = () => Date.now() - 30 * 86400000
export async function savePictures(
  canvasId: string,
  id: string,
  { before, after }: z.infer<typeof pictures>,
  takenAt: number,
) {
  if (takenAt <= cutoff()) return
  await db.transaction(async (tx) => {
    await tx.select({ id: canvases.id }).from(canvases).where(eq(canvases.id, canvasId)).for('update')
    await tx
      .insert(t)
      .values({ canvasId, id, takenAt, before: before.png, after: after.png, bounds: [before.bounds, after.bounds] })
      .onConflictDoNothing()
    const older = tx
      .select({ id: t.id })
      .from(t)
      .where(eq(t.canvasId, canvasId))
      .orderBy(desc(t.takenAt), desc(t.id))
      .offset(100)
    await tx.delete(t).where(and(eq(t.canvasId, canvasId), or(lte(t.takenAt, cutoff()), inArray(t.id, older))))
  })
}
export async function readPictures(canvasId: string, id: string) {
  const [row] = await db
    .select()
    .from(t)
    .where(and(eq(t.canvasId, canvasId), eq(t.id, id), gt(t.takenAt, cutoff())))
  if (!row) return null
  return {
    before: { bounds: row.bounds[0], png: Buffer.from(row.before).toString('base64') },
    after: { bounds: row.bounds[1], png: Buffer.from(row.after).toString('base64') },
  }
}
