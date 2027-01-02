import { expect, it, vi } from 'vitest'
import sharp from 'sharp'

const objects = new Map<string, Buffer>()
vi.mock('../server/storage.ts', () => ({
  putObject: async (key: string, buf: Buffer) => void objects.set(key, buf),
}))
vi.mock('../server/db/index.ts', () => ({
  db: { insert: () => ({ values: async () => {} }), select: () => ({ from: async () => [] }) },
}))
const { createBackground } = await import('../server/backgrounds.ts')

it('turns an upright-by-EXIF upload into display and thumb webp with its average colour', async () => {
  /* stored sideways: orientation 6 swaps the sides */
  const upload = await sharp({ create: { width: 1300, height: 1400, channels: 3, background: '#ff0000' } })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer()

  const outcome = await createBackground(upload, { skipModel: true })

  expect(outcome).toMatchObject({ status: 'created', entry: { width: 1400, height: 1300, avg_color: '#fe0000' } })
  const [display, thumb] = await Promise.all([...objects.values()].map((bytes) => sharp(bytes).metadata()))
  expect(display).toMatchObject({ format: 'webp', width: 1400 })
  expect(thumb).toMatchObject({ format: 'webp', width: 320 })
})

it('refuses bytes that are not an image', async () => {
  await expect(createBackground(Buffer.from('not an image'), { skipModel: true })).rejects.toThrow('not an image')
})
