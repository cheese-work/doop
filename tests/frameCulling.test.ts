import { describe, expect, it } from 'vitest'
import { MAX_LIVE_MOUNTS, framesToMount } from '../src/lib/frameCulling.ts'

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

  const view = { x: 0, y: 0, zoom: 0.5 }

  it('at rest keeps no mount live once it has its picture, and HTML frames keep their own cap (RC-301)', () => {
    const frames = [...phones(25), ...Array.from({ length: 5 }, (_, i) => frame(`h${i}`, i * 500, 0, 400, 400))]
    for (const zoom of [0.14, 0.5, 1]) {
      const ids = framesToMount(frames, { x: 0, y: 0, zoom }, big, new Set(), { mounts: all(25) })
      expect([...ids].filter((id) => id.startsWith('m'))).toEqual([])
    }
    const html = framesToMount(frames, view, big, new Set(), { mounts: all(25) })
    expect([...html].filter((id) => id.startsWith('h'))).toHaveLength(5)
  })

  it('keeps the focused mount and the one before it, and a missing picture outranks the latter', () => {
    const keep = new Set(['m24'])
    const opts = { mounts: all(25), warm: 'm3' }
    expect([...framesToMount(phones(25), view, big, keep, opts)].sort()).toEqual(['m24', 'm3'])
    const ids = framesToMount(phones(25), view, big, keep, { ...opts, needPicture: new Set(['m0', 'm1']) })
    expect(ids.size).toBe(MAX_LIVE_MOUNTS)
    expect(ids.has('m24')).toBe(true)
    expect(ids.has('m3')).toBe(false)
    /* the page before it is hidden, or gone from this page */
    const hidden = phones(25).map((f) => (f.id === 'm3' ? { ...f, hidden: true } : f))
    expect([...framesToMount(hidden, view, big, keep, opts)]).toEqual(['m24'])
    expect([...framesToMount(phones(2), view, big, new Set(), opts)]).toEqual([])
  })

  it('gives the room left to the nearest mounts when a picture is not enough (`live`)', () => {
    const opts = { mounts: all(25), live: true }
    expect(framesToMount(phones(25), view, big, new Set(), opts).size).toBe(MAX_LIVE_MOUNTS)
    const ids = framesToMount(phones(25), view, big, new Set(['m24']), opts)
    expect(ids.size).toBe(MAX_LIVE_MOUNTS)
    expect(ids.has('m24')).toBe(true)
  })

  it('boots no live page off the stage, and keeps one that is already live there', () => {
    /* 400%: the middle phone fills the stage, its neighbours are off both sides (RC-301: a pan swapped them) */
    const row = [frame('left', 0, 0, 400, 800), frame('mid', 700, 0, 400, 800), frame('right', 1400, 0, 400, 800)]
    const at = (dx: number, held?: ReadonlySet<string>, needPicture?: ReadonlySet<string>) =>
      [
        ...framesToMount(row, { x: -2900 + dx, y: 0, zoom: 4 }, { width: 1400, height: 800 }, new Set(), {
          mounts: new Set(['left', 'mid', 'right']),
          live: true,
          held,
          needPicture,
        }),
      ].sort()
    expect(at(0)).toEqual(['mid'])
    expect(at(-60)).toEqual(['mid'])
    expect(at(0, new Set(['mid', 'left']))).toEqual(['left', 'mid'])
    expect(at(-60, new Set(['mid', 'left']))).toEqual(['left', 'mid'])
    /* panned until the right one shows: the stage comes first */
    expect(at(-2000, new Set(['mid', 'left']))).toEqual(['mid', 'right'])
    /* a missing picture is no reason to boot off the stage there either; a page that is up stays */
    expect(at(0, undefined, new Set(['left']))).toEqual(['mid'])
    expect(at(0, undefined, new Set(['mid', 'left']))).toEqual(['mid'])
    expect(at(0, new Set(['left']), new Set(['left']))).toEqual(['left', 'mid'])
  })

  it('gives no slot to a boot nobody can see: an isolated mount off the stage never says ready (RC-549)', () => {
    /* 100%: one phone fills the stage, the other two are near it and off both sides */
    const row = [frame('left', 0, 0, 400, 800), frame('mid', 700, 0, 400, 800), frame('right', 1400, 0, 400, 800)]
    const mounts = new Set(['left', 'mid', 'right'])
    const at = (opts: { needPicture?: ReadonlySet<string>; warm?: string; held?: ReadonlySet<string> }) =>
      [
        ...framesToMount(row, { x: -700, y: 0, zoom: 1 }, { width: 400, height: 800 }, new Set(), { mounts, ...opts }),
      ].sort()
    expect(at({ needPicture: mounts })).toEqual(['mid'])
    expect(at({ warm: 'left' })).toEqual([])
    /* a page that is already up stays */
    expect(at({ warm: 'left', held: new Set(['left']) })).toEqual(['left'])
  })

  it('at 12% boots mounts that still need a picture, nearest first, and none that has one', () => {
    const needPicture = new Set(['m3', 'm12', 'm24'])
    const ids = framesToMount(phones(25), { x: 100, y: 50, zoom: 0.12 }, big, new Set(), {
      mounts: all(25),
      needPicture,
    })
    expect(ids.size).toBe(MAX_LIVE_MOUNTS)
    expect([...ids].every((id) => needPicture.has(id))).toBe(true)
  })

  it('rotates every mount on the stage through the budget until each has a picture, a focused one included', () => {
    const need = new Set(all(25))
    for (let round = 0; round < 25; round++) {
      const ids = framesToMount(phones(25), view, big, new Set(['m0']), { mounts: all(25), needPicture: need })
      expect(ids.size).toBeLessThanOrEqual(MAX_LIVE_MOUNTS)
      for (const id of ids) need.delete(id)
    }
    const onStage = phones(25).filter(
      (f) => f.x * view.zoom + view.x < big.width && f.y * view.zoom + view.y < big.height,
    )
    expect(onStage.length).toBeGreaterThan(MAX_LIVE_MOUNTS)
    expect(onStage.filter((f) => need.has(f.id))).toEqual([])
  })

  it('gives no live or picture slot to a hidden frame', () => {
    /* ReviewMan, RC-290 @ d99ad051: the two nearest mounts hidden took both picture boots and the rest stayed blank */
    const view = { x: 100, y: 50, zoom: 0.12 }
    const opts = { mounts: all(25), needPicture: all(25) }
    const nearest = framesToMount(phones(25), view, big, new Set(), opts)
    const frames = phones(25).map((f) => (nearest.has(f.id) ? { ...f, hidden: true } : f))
    const ids = framesToMount(frames, view, big, new Set(), opts)
    expect(ids.size).toBe(MAX_LIVE_MOUNTS)
    expect([...ids].filter((id) => nearest.has(id))).toEqual([])
  })

  it('orders visible picture boots by distance to the cursor and leaves off-stage slots empty', () => {
    const frames = [
      frame('left', 20, 0, 100, 100),
      frame('right', 300, 0, 100, 100),
      frame('far', 990, 0, 100, 100),
      frame('edge', -110, 0, 100, 100),
    ]
    const ids = new Set(frames.map((f) => f.id))
    const options = { mounts: ids, needPicture: ids, pivot: { x: 0, y: 50 } }
    const view = { x: 0, y: 0, zoom: 1 }
    expect([...framesToMount(frames, view, stage, new Set(), options)]).toEqual(['left', 'right'])
    expect([...framesToMount(frames, { ...view, x: -930 }, stage, new Set(), options)]).toEqual(['far'])
    expect([...framesToMount(frames, view, stage, new Set(), { ...options, pivot: { x: 399, y: 50 } })]).toEqual([
      'right',
      'left',
    ])
  })
})

it('never boots a pictured mount merely because it is on screen, including deep zoom', () => {
  const frames = [frame('picture', 0)]
  const opts = { mounts: new Set(['picture']), pictures: new Set(['picture']), live: true }
  expect(framesToMount(frames, { x: 0, y: 0, zoom: 2 }, stage, new Set(), opts).size).toBe(0)
  expect(framesToMount(frames, { x: 0, y: 0, zoom: 2 }, stage, new Set(['picture']), opts).has('picture')).toBe(true)
})
