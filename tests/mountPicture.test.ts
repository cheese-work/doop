import { expect, it, vi } from 'vitest'
import sharp from 'sharp'
import { validatePicture, saveMountPicture, readMountPicture, mountPictureOrNextStep } from '../server/mountPicture.ts'

it('accepts a decoded PNG and rejects non-PNG or oversized input', async () => {
  const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: 'red' } })
    .png()
    .toBuffer()
  await expect(validatePicture(png)).resolves.toBeUndefined()
  await expect(validatePicture(Buffer.from('not png'))).rejects.toThrow()
  await expect(validatePicture(Buffer.alloc(2 * 1024 * 1024 + 1))).rejects.toThrow()
  await expect(validatePicture(png.subarray(0, 12))).rejects.toThrow()
})

const state = vi.hoisted(() => ({ buildId: 'b1', objects: new Map<string, Buffer>() }))
vi.mock('../server/mountFrames.ts', () => ({
  readMountFile: async () => ({ buildId: state.buildId, sha: 'a'.repeat(40) }),
  readMountSnapshot: async () => ({ failure: 'HTTP status 404' }),
}))
vi.mock('../server/storage.ts', () => ({
  getObject: async (key: string) => state.objects.get(key) ?? null,
  putObject: async (key: string, bytes: Buffer) => {
    state.objects.set(key, bytes)
  },
}))

it('returns a picture or an actionable next step, reports stale builds and bounds replacement to one object', async () => {
  const frame = {
    id: 'Home',
    canvasId: 'canvas',
    html: '<meta name="doop-mount" content="/api/mounts/apps/app/main/?screen=Home">',
  } as import('../shared/types.ts').Frame
  const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: 'blue' } })
    .png()
    .toBuffer()
  await expect(mountPictureOrNextStep(frame)).rejects.toThrow('Open /c/canvas as a signed-in editor')
  await saveMountPicture(frame, 'b1', png)
  expect((await readMountPicture(frame))?.newerBuild).toBe(false)
  state.buildId = 'b2'
  expect((await readMountPicture(frame))?.newerBuild).toBe(true)
  await expect(saveMountPicture(frame, 'b1', png)).rejects.toThrow('build changed')
  await saveMountPicture(frame, 'b2', png)
  expect((await readMountPicture(frame))?.buildId).toBe('b2')
  expect((await mountPictureOrNextStep(frame)).png).toEqual(png)
  expect(state.objects.size).toBe(1)
})

it('invalidates and replaces a capture when the frame design size changes', async () => {
  const frame = {
    id: 'resized',
    canvasId: 'canvas',
    width: 390,
    height: 844,
    html: '<meta name="doop-mount" content="/api/mounts/apps/app/main/?screen=Home">',
  } as import('../shared/types.ts').Frame
  const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: 'red' } })
    .png()
    .toBuffer()
  await saveMountPicture(frame, state.buildId, png)
  frame.width = 500
  expect((await readMountPicture(frame))?.newerBuild).toBe(true)
  await saveMountPicture(frame, state.buildId, png)
  expect((await readMountPicture(frame))?.newerBuild).toBe(false)
})
