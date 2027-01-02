import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { z } from 'zod'
import { detectMountUrl, isSafeMountPath, parseStaticMountTarget } from '../shared/mountApps.ts'
import { pageFrames } from '../shared/pages.ts'
import type { Canvas } from '../shared/types.ts'

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const geometry = z.object({
  id: z.string().min(1),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive().finite(),
  height: z.number().positive().finite(),
})
const frame = geometry.extend({
  screen: z.string().regex(/^[a-zA-Z0-9._-]+$/),
  digest,
})
const schema = z.object({
  canvasId: z.string().min(1),
  pageId: z.string().min(1),
  mount: z
    .string()
    .regex(/^\/api\/mounts\/apps\/fc001\/[^/?#]+\/$/)
    .refine(isSafeMountPath),
  buildId: z.string().min(1),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  frames: z.array(frame).length(43),
  otherFrames: z.array(geometry).max(2),
  image: z
    .string()
    .max(24_000)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  imageDigest: digest,
})
export type Fc001Overview = z.infer<typeof schema>

export async function readFc001Overview(file: string): Promise<Fc001Overview> {
  const manifest = schema.parse(JSON.parse(await readFile(file, 'utf8')))
  const image = Buffer.from(manifest.image, 'base64')
  if (createHash('sha256').update(image).digest('hex') !== manifest.imageDigest)
    throw new Error('FC001 overview sheet digest mismatch')
  const { format, width, height, pages } = await sharp(image).metadata()
  if (format !== 'webp' || width !== 252 || height !== 305 || (pages ?? 1) !== 1)
    throw new Error('FC001 overview needs a single 252×305 WebP')
  const layout = [...manifest.frames, ...manifest.otherFrames]
  if (new Set(layout.map((entry) => entry.id)).size !== layout.length)
    throw new Error('FC001 overview frame IDs must be unique')
  return manifest
}

export function matchesFc001Layout(canvas: Canvas, overview: Fc001Overview): boolean {
  const frames = pageFrames(canvas, overview.pageId).filter((entry) => !entry.hidden)
  const layout = [...overview.frames, ...overview.otherFrames]
  if (frames.length !== layout.length) return false
  const byId = new Map(frames.map((entry) => [entry.id, entry]))
  return layout.every((entry) => {
    const live = byId.get(entry.id)
    if (
      !live ||
      live.rotation ||
      live.x !== entry.x ||
      live.y !== entry.y ||
      live.width !== entry.width ||
      live.height !== entry.height
    )
      return false
    const url = detectMountUrl(live.html)
    if (!('screen' in entry)) return url === null
    if (!isSafeMountPath(url)) return false
    const target = parseStaticMountTarget(url)
    return target?.dir === overview.mount && target.key === entry.screen
  })
}

const mountMeta = z.object({
  buildId: z.string(),
  sha: z.string(),
  snapshotPreviews: z.record(z.string(), z.unknown()),
})

export function matchesFc001Build(value: unknown, overview: Fc001Overview): boolean {
  const parsed = mountMeta.safeParse(value)
  return (
    parsed.success &&
    parsed.data.buildId === overview.buildId &&
    parsed.data.sha === overview.commit &&
    overview.frames.every(
      ({ screen, digest }) =>
        Object.hasOwn(parsed.data.snapshotPreviews, screen) && parsed.data.snapshotPreviews[screen] === digest,
    )
  )
}
