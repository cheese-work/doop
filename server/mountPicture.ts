/** Client-drawn Compose pictures. One bounded, atomic object per frame; no schema or server renderer. */
import { MountNotRenderableError } from './mountRender.ts'
import { detectMountUrl, isSafeMountPath, parseStaticMountTarget } from '../shared/mountApps.ts'
import type { Frame } from '../shared/types.ts'
import { readMountFile, readMountSnapshot } from './mountFrames.ts'
import { env } from './env.ts'
import { getObject, putObject } from './storage.ts'

const MAX_PICTURE_BYTES = 2 * 1024 * 1024

export async function validatePicture(png: Buffer): Promise<void> {
  if (png.length > MAX_PICTURE_BYTES || !png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    throw new Error('expected a PNG of at most 2 MiB')
  const { default: sharp } = await import('sharp')
  const image = sharp(png, { limitInputPixels: 16_000_000 })
  const meta = await image.metadata()
  if (meta.format !== 'png' || !meta.width || !meta.height || (meta.pages && meta.pages > 1))
    throw new Error('expected a single PNG image')
  await image.raw().toBuffer()
}
async function identity(frame: Frame, timeoutMs = env.MOUNT_UPSTREAM_TIMEOUT_MS) {
  const url = detectMountUrl(frame.html)
  if (!url) throw new Error('not a mounted screen')
  return { url, width: frame.width, height: frame.height, ...(await buildIdentity(url, timeoutMs)) }
}

async function buildIdentity(url: string, timeoutMs: number) {
  const meta = (await readMountFile({ upstreamUrl: env.MOUNT_UPSTREAM_URL, timeoutMs }, url, 'meta.json')) as
    { buildId?: unknown; sha?: unknown } | undefined
  if (!meta?.buildId || typeof meta.sha !== 'string' || !/^[0-9a-f]{40}$/.test(meta.sha))
    throw new Error('current build metadata is unavailable')
  return { buildId: String(meta.buildId), commit: meta.sha }
}
interface Picture {
  url: string
  width: number
  height: number
  buildId: string
  commit: string
  capturedAt: string
  png: string
}
const keyOf = (frame: Frame) => `mount-${frame.id}.json`
const writes = new Map<string, Promise<void>>()
const probes = new Map<string, ReturnType<typeof identity>>()
export async function readMountPicture(frame: Frame) {
  const bytes = await getObject(keyOf(frame))
  if (!bytes) return null
  const stored = JSON.parse(bytes.toString()) as Picture
  if (stored.url !== detectMountUrl(frame.html)) return null
  const key = stored.url.split('?')[0]!
  if (!probes.has(key))
    probes.set(
      key,
      identity(frame, Math.min(500, env.MOUNT_UPSTREAM_TIMEOUT_MS)).finally(() => probes.delete(key)),
    )
  const current = await probes.get(key)!.catch(() => null)
  return {
    ...stored,
    newerBuild:
      !current ||
      stored.buildId !== current.buildId ||
      stored.commit !== current.commit ||
      stored.width !== frame.width ||
      stored.height !== frame.height,
  }
}
/** Serialize per frame so simultaneous editor tabs cannot grow storage or overwrite a newer capture with an old build. */
export async function saveMountPicture(frame: Frame, buildId: string, png: Buffer): Promise<void> {
  await validatePicture(png)
  const previous = writes.get(frame.id) ?? Promise.resolve()
  const saving = previous
    .catch(() => {})
    .then(async () => {
      const current = await identity(frame)
      if (current.buildId !== buildId) throw new Error('build changed; capture the current build')
      const old = await readMountPicture(frame)
      if (old && !old.newerBuild && old.buildId === buildId && old.commit === current.commit) return
      const picture: Picture = { ...current, capturedAt: new Date().toISOString(), png: png.toString('base64') }
      await putObject(keyOf(frame), Buffer.from(JSON.stringify(picture)), 'application/json')
    })
  writes.set(frame.id, saving)
  try {
    await saving
  } finally {
    if (writes.get(frame.id) === saving) writes.delete(frame.id)
  }
}

type PublishPicture = { png: Buffer; note: string } | { failure: string }

async function readPublishPicture(frame: Frame): Promise<PublishPicture | null> {
  const url = detectMountUrl(frame.html)
  if (!isSafeMountPath(url)) return null
  const target = parseStaticMountTarget(url)
  if (!target) return null
  const timeoutMs = Math.min(3000, env.MOUNT_UPSTREAM_TIMEOUT_MS)
  const before = await buildIdentity(target.dir, timeoutMs).catch(() => null)
  if (!before) return { failure: 'initial build metadata' }

  // The snapshot deadline includes downloading the whole PNG. Metadata probes remain short.
  const snapshot = await readMountSnapshot(
    { upstreamUrl: env.MOUNT_UPSTREAM_URL, timeoutMs: Math.min(15_000, env.MOUNT_UPSTREAM_TIMEOUT_MS) },
    url,
    MAX_PICTURE_BYTES,
  )
  if ('failure' in snapshot) return snapshot
  // The publisher can swap the mount directory while the PNG is in flight.
  const after = await buildIdentity(target.dir, timeoutMs).catch(() => null)
  if (!after) return { failure: 'build metadata recheck' }
  if (before.buildId !== after.buildId || before.commit !== after.commit) return { failure: 'build changed' }
  try {
    await validatePicture(snapshot.png)
  } catch {
    return { failure: 'PNG validation' }
  }
  return { png: snapshot.png, note: `Publish picture: build ${before.buildId}, commit ${before.commit}.` }
}

export async function mountPictureOrNextStep(frame: Frame): Promise<{ png: Buffer; note: string }> {
  const picture = await readMountPicture(frame).catch(() => null)
  if (picture) {
    const refresh = picture.newerBuild ? ' A newer build exists; open the canvas as an editor to refresh.' : ''
    return {
      png: Buffer.from(picture.png, 'base64'),
      note: `Browser capture: build ${picture.buildId}, commit ${picture.commit}, captured ${picture.capturedAt}.${refresh}`,
    }
  }
  const published = await readPublishPicture(frame)
  if (published && 'png' in published) return published
  throw new MountNotRenderableError(frame.name, frame.canvasId, published?.failure)
}
