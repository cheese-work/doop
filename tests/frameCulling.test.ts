import { describe, expect, it } from 'vitest'
import { MAX_LIVE_MOUNTS, MAX_MOUNT_IFRAMES, PREVIEW_BOOTS, framesToMount } from '../src/lib/frameCulling.ts'

const stage = { width: 400, height: 800 }
const frame = (id: string, x: number, y = 0, width = 2200, height = 5500) => ({ id, x, y, width, height })

describe('framesToMount', () => {
  it('mounts a frame that overlaps the stage and skips one far off-screen', () => {
    const frames = [frame('near', 0), frame('far', 100_000)]
    const ids = framesToMount(frames, { x: 0, y: 0, zoom: 1 }, stage, new Set())
    expect([...ids]).toEqual(['near'])
  })

  it('mounts a frame within one stage of the edge, so a pan does not reveal a blank frame', () => {
    const frames = [frame('beside', 600, 0, 200, 100), frame('beyond', 1300, 0, 200, 100)]
    const ids = framesToMount(frames, { x: 0, y: 0, zoom: 1 }, stage, new Set())
    expect([...ids]).toEqual(['beside'])
  })

  it('follows the camera: pan and zoom move the screen rect', () => {
    const frames = [frame('a', 0), frame('b', 5000)]
    const panned = framesToMount(frames, { x: -5000, y: 0, zoom: 1 }, stage, new Set())
    expect([...panned]).toEqual(['b'])
    const zoomedIn = framesToMount(frames, { x: 0, y: 0, zoom: 0.5 }, stage, new Set())
    expect([...zoomedIn]).toEqual(['a'])
  })

  it('always keeps the listed frames, e.g. the selection', () => {
    const frames = [frame('far', 100_000)]
    expect([...framesToMount(frames, { x: 0, y: 0, zoom: 1 }, stage, new Set(['far']))]).toEqual(['far'])
  })

  it('mounts everything before the stage has a size', () => {
    const frames = [frame('far', 100_000)]
    expect([...framesToMount(frames, { x: 0, y: 0, zoom: 1 }, { width: 0, height: 0 }, new Set())]).toEqual(['far'])
  })

  it('mounts no frame that is narrower than 160 px on screen, so a zoomed-out file holds no live iframes', () => {
    const frames = Array.from({ length: 50 }, (_, i) => frame(`f${i}`, i * 40, 0, 390, 844))
    // 390 × 0.4 = 156 px wide: too small to read
    expect(framesToMount(frames, { x: 0, y: 0, zoom: 0.4 }, stage, new Set()).size).toBe(0)
    // 390 × 0.5 = 195 px wide: readable
    expect(framesToMount(frames, { x: 0, y: 0, zoom: 0.5 }, stage, new Set()).size).toBeGreaterThan(0)
  })

  it('mounts at most 24 frames, the ones nearest the stage centre first', () => {
    const frames = Array.from({ length: 100 }, (_, i) => frame(`f${i}`, i * 10, 0, 400, 400))
    const ids = framesToMount(frames, { x: 0, y: 0, zoom: 1 }, { width: 1000, height: 800 }, new Set())
    expect(ids.size).toBe(24)
    // stage centre is x=500: frame centres at 200 + 10i, so i=30 is nearest
    expect(ids.has('f30')).toBe(true)
    expect(ids.has('f0')).toBe(false)
    expect(ids.has('f99')).toBe(false)
  })

  it('keeps selected frames live on top of the cap, even when small or far', () => {
    const frames = [
      ...Array.from({ length: 30 }, (_, i) => frame(`f${i}`, i * 10, 0, 400, 400)),
      frame('tiny', 100_000, 0, 10, 10),
    ]
    const ids = framesToMount(frames, { x: 0, y: 0, zoom: 1 }, { width: 1000, height: 800 }, new Set(['tiny']))
    expect(ids.has('tiny')).toBe(true)
    expect(ids.size).toBe(25)
  })

  it('on the erus mix at fit-all zoom mounts 24 or fewer', () => {
    const sizes = [
      [390, 844],
      [1440, 900],
      [390, 867],
      [1440, 1800],
    ]
    const frames = Array.from({ length: 645 }, (_, i) => {
      const [w, h] = sizes[i % 4] as [number, number]
      return frame(`e${i}`, (i % 40) * 1500, Math.floor(i / 40) * 1900, w, h)
    })
    const ids = framesToMount(frames, { x: 0, y: 0, zoom: 0.025 }, { width: 1600, height: 900 }, new Set())
    expect(ids.size).toBeLessThanOrEqual(24)
  })
})

/* RC-290: a live Compose mount holds a WebGL context and Chrome keeps 16 per page, so mounts have their own cap; a mount
   too small to read live but with no picture yet boots briefly, a couple at a time, so its picture can be taken. */
describe('framesToMount with mounts (RC-290)', () => {
  const phones = (n: number) =>
    Array.from({ length: n }, (_, i) => frame(`m${i}`, (i % 5) * 711, Math.floor(i / 5) * 1146, 411, 826))
  const all = (n: number) => new Set(phones(n).map((f) => f.id))
  const big = { width: 1440, height: 900 }

  it('holds at most MAX_LIVE_MOUNTS readable mounts, nearest the centre first, and HTML frames keep their own cap', () => {
    const frames = [...phones(25), ...Array.from({ length: 5 }, (_, i) => frame(`h${i}`, i * 500, 0, 400, 400))]
    const ids = framesToMount(frames, { x: 0, y: 0, zoom: 0.5 }, big, new Set(), { mounts: all(25) })
    expect([...ids].filter((id) => id.startsWith('m'))).toHaveLength(MAX_LIVE_MOUNTS)
    expect([...ids].filter((id) => id.startsWith('h'))).toHaveLength(5)
    expect(ids.has('m24')).toBe(false)
  })

  it('keeps the selection beyond the mount cap', () => {
    const ids = framesToMount(phones(25), { x: 0, y: 0, zoom: 0.5 }, big, new Set(['m24']), { mounts: all(25) })
    expect(ids.size).toBe(MAX_LIVE_MOUNTS + 1)
    expect(ids.has('m24')).toBe(true)
  })

  it('at 12% boots PREVIEW_BOOTS mounts that still need a picture, nearest first, and none that has one', () => {
    const needPicture = new Set(['m3', 'm12', 'm24'])
    const ids = framesToMount(phones(25), { x: 100, y: 50, zoom: 0.12 }, big, new Set(), {
      mounts: all(25),
      needPicture,
    })
    expect(ids.size).toBe(PREVIEW_BOOTS)
    expect([...ids].every((id) => needPicture.has(id))).toBe(true)
    expect(framesToMount(phones(25), { x: 100, y: 50, zoom: 0.12 }, big, new Set(), { mounts: all(25) }).size).toBe(0)
  })

  it('rotates readable mounts past the cap through the picture boots until every near one has a picture', () => {
    /* ReviewMan, RC-290 @ d99ad051: straight to 50% before any picture, the frames past the 4 live ones stayed blank */
    const view = { x: 0, y: 0, zoom: 0.5 }
    const need = new Set(all(25))
    const live = framesToMount(phones(25), view, big, new Set(), { mounts: all(25) })
    let rounds = 0
    for (;;) {
      const ids = framesToMount(phones(25), view, big, new Set(), { mounts: all(25), needPicture: need })
      expect(ids.size).toBeLessThanOrEqual(MAX_MOUNT_IFRAMES - 1)
      const boots = [...ids].filter((id) => !live.has(id))
      if (!boots.length) break
      expect(boots.length).toBeLessThanOrEqual(PREVIEW_BOOTS)
      for (const id of ids) need.delete(id)
      rounds++
    }
    /* every mount near and readable has had its turn: none of them is left without a picture */
    const nearReadable = phones(25).filter((f) => framesToMount([f], view, big, new Set()).has(f.id))
    expect(rounds).toBeGreaterThan(0)
    expect(nearReadable.filter((f) => need.has(f.id)).map((f) => f.id)).toEqual([])
  })

  it('gives no live or picture slot to a hidden frame', () => {
    /* ReviewMan, RC-290 @ d99ad051: the two nearest mounts hidden took both picture boots and the rest stayed blank */
    const view = { x: 100, y: 50, zoom: 0.12 }
    const opts = { mounts: all(25), needPicture: all(25) }
    const nearest = framesToMount(phones(25), view, big, new Set(), opts)
    const frames = phones(25).map((f) => (nearest.has(f.id) ? { ...f, hidden: true } : f))
    const ids = framesToMount(frames, view, big, new Set(), opts)
    expect(ids.size).toBe(PREVIEW_BOOTS)
    expect([...ids].filter((id) => nearest.has(id))).toEqual([])
  })

  it('boots no picture for a mount far off the stage', () => {
    const ids = framesToMount(phones(25), { x: -100_000, y: 0, zoom: 0.12 }, big, new Set(), {
      mounts: all(25),
      needPicture: all(25),
    })
    expect(ids.size).toBe(0)
  })
})
