import { and, asc, desc, eq, gte, isNotNull, isNull, lte, or } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import type { FigmaJobResult } from '../shared/figmaJobs.ts'
import { db } from './db/index.ts'
import { figmaJobs } from './db/schema.ts'

export type FigmaJob = typeof figmaJobs.$inferSelect
type Patch = Partial<typeof figmaJobs.$inferInsert>

function receipt(job: FigmaJob): FigmaJobResult {
  const { id, manifest, state, frames, retryAt, error, recovery } = job
  return { id, total: manifest?.items.length ?? null, state, frames, retryAt, error, recovery }
}

export async function enqueueFigma(userId: string, canvasId: string, input: FigmaJob['input']) {
  const [job] = await db
    .insert(figmaJobs)
    .values({ id: nanoid(), userId, canvasId, input, updatedAt: Date.now() })
    .returning()
  return receipt(job!)
}

export async function readFigmaJob(
  userId: string,
  canvasId: string,
  id?: string,
  retry = false,
): Promise<FigmaJobResult | null> {
  const owned = and(
    eq(figmaJobs.userId, userId),
    eq(figmaJobs.canvasId, canvasId),
    id ? eq(figmaJobs.id, id) : undefined,
  )
  const [job] = await db.select().from(figmaJobs).where(owned).orderBy(desc(figmaJobs.updatedAt)).limit(1)
  if (!job) return null
  const retryable =
    job.state === 'paused' || (job.state === 'done' && job.frames.some((frame) => frame.state === 'failed'))
  if (!retry || !retryable) return receipt(job)
  const [updated] = await db
    .update(figmaJobs)
    .set({
      state: 'queued',
      frames: job.frames.filter((frame) => frame.state !== 'failed'),
      retryAt: null,
      attempts: 0,
      error: null,
      recovery: null,
      updatedAt: Date.now(),
    })
    .where(and(owned, eq(figmaJobs.id, job.id), eq(figmaJobs.state, job.state)))
    .returning()
  return receipt(updated ?? job)
}

async function claim() {
  const now = Date.now()
  const ready = and(
    or(eq(figmaJobs.state, 'queued'), eq(figmaJobs.state, 'waiting')),
    or(isNull(figmaJobs.retryAt), lte(figmaJobs.retryAt, now)),
  )
  const [job] = await db
    .select({ id: figmaJobs.id, lease: figmaJobs.lease })
    .from(figmaJobs)
    .where(or(isNotNull(figmaJobs.lease), ready))
    .orderBy(desc(isNotNull(figmaJobs.lease)), asc(figmaJobs.updatedAt))
    .limit(1)
  if (!job) return
  try {
    const [claimed] = await db
      .update(figmaJobs)
      .set({ state: 'running', lease: nanoid(), leaseUntil: now + 120_000 })
      .where(
        and(
          eq(figmaJobs.id, job.id),
          job.lease
            ? and(eq(figmaJobs.lease, job.lease), lte(figmaJobs.leaseUntil, now))
            : and(isNull(figmaJobs.lease), ready),
        ),
      )
      .returning()
    return claimed
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string; code?: string } }).cause
    if (cause?.code !== '23505' || cause.constraint !== 'figma_jobs_worker') throw error
  }
}

export async function runFigmaJobStep(process: (job: FigmaJob, renew: () => Promise<void>) => Promise<Patch>) {
  const job = await claim()
  if (!job) return false
  const held = and(eq(figmaJobs.id, job.id), eq(figmaJobs.lease, job.lease!))
  const renew = async () => {
    const [row] = await db
      .update(figmaJobs)
      .set({ leaseUntil: Date.now() + 120_000 })
      .where(and(held, gte(figmaJobs.leaseUntil, Date.now())))
      .returning({ id: figmaJobs.id })
    if (!row) throw new Error('Figma job lease expired')
  }
  const patch = await process(job, renew)
  await db
    .update(figmaJobs)
    .set({
      state: 'queued',
      error: null,
      recovery: null,
      attempts: 0,
      retryAt: null,
      ...patch,
      lease: null,
      leaseUntil: null,
      updatedAt: Date.now(),
    })
    .where(and(held, gte(figmaJobs.leaseUntil, Date.now())))
  return true
}
