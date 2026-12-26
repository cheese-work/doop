/**
 * Before and after of a mounted screen (RC-715): the server cannot draw a mount, so it compares the pictures browsers
 * drew, the first of each (mount URL, build) state, the newest two per frame.
 */
import { and, desc, eq, notInArray } from 'drizzle-orm'
import { detectMountUrl } from '../shared/mountApps.ts'
import type { Frame, MountComparison } from '../shared/types.ts'
import { db } from './db/index.ts'
import { mountShots } from './db/schema.ts'
import { env } from './env.ts'
import { readMountFile } from './mountFrames.ts'

type Shot = typeof mountShots.$inferSelect

const latestTwo = (frameId: string) =>
  db.select().from(mountShots).where(eq(mountShots.frameId, frameId)).orderBy(desc(mountShots.takenAt)).limit(2)

/** The build the mount host publishes now: '' for a mount without one, undefined when the host cannot be read. */
async function publishedBuild(mountUrl: string): Promise<string | undefined> {
  const meta = await readMountFile(
    { upstreamUrl: env.MOUNT_UPSTREAM_URL, timeoutMs: env.MOUNT_UPSTREAM_TIMEOUT_MS },
    mountUrl,
    'meta.json',
  )
  if (meta === undefined) return undefined
  const id = (meta as { buildId?: unknown } | null)?.buildId
  return typeof id === 'string' || typeof id === 'number' ? String(id).trim() : ''
}

/** False when the picture is of a mount or a build the frame no longer shows. */
export async function recordMountShot(frame: Frame, mountUrl: string, buildId: string, png: Buffer): Promise<boolean> {
  if (detectMountUrl(frame.html) !== mountUrl) return false
  const published = await publishedBuild(mountUrl)
  if (published !== undefined && published !== buildId) return false
  const [latest] = await latestTwo(frame.id)
  if (latest?.mountUrl === mountUrl && latest.buildId === buildId) return true
  const shot = { png: png.toString('base64'), takenAt: Date.now(), changedBy: frame.updatedBy }
  await db
    .insert(mountShots)
    .values({ frameId: frame.id, canvasId: frame.canvasId, mountUrl, buildId, ...shot })
    .onConflictDoUpdate({ target: [mountShots.frameId, mountShots.mountUrl, mountShots.buildId], set: shot })
  const kept = (await latestTwo(frame.id)).map((s) => s.takenAt)
  await db.delete(mountShots).where(and(eq(mountShots.frameId, frame.id), notInArray(mountShots.takenAt, kept)))
  return true
}

const side = (shot: Shot | undefined) => (shot ? { png: shot.png, takenAt: shot.takenAt, buildId: shot.buildId } : null)

export async function compareMountShots(frame: Frame): Promise<MountComparison> {
  const mountUrl = detectMountUrl(frame.html)
  const [latest, previous] = await latestTwo(frame.id)
  if (!mountUrl || !latest) {
    return {
      changed: false,
      before: null,
      after: null,
      reason: 'No browser has drawn this screen yet; open the canvas.',
    }
  }
  const published = await publishedBuild(mountUrl)
  const moved = latest.mountUrl !== mountUrl
  const rebuilt = published !== undefined && published !== latest.buildId
  if (moved || rebuilt) {
    return {
      changed: true,
      change: moved ? `screen changed by ${frame.updatedBy}` : `build ${published} published`,
      before: side(latest),
      after: null,
      reason: 'No browser has drawn the screen as it is now; open the canvas to see the after side.',
    }
  }
  const unread = published === undefined ? 'The mount host could not be read, so a newer build may exist. ' : ''
  if (!previous) {
    const reason = `${unread}This is the first picture of the screen; the next change shows it here.`
    return { changed: false, before: null, after: side(latest), reason }
  }
  return {
    changed: true,
    change:
      previous.mountUrl === latest.mountUrl
        ? `build ${latest.buildId} published`
        : `screen changed by ${latest.changedBy}`,
    before: side(previous),
    after: side(latest),
    ...(unread && { reason: unread.trim() }),
  }
}
