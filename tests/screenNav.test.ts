import { describe, expect, it } from 'vitest'
import { defaultView, focusArrows, readScreenNav, type Box, type NavArrow, type ScreenNav } from '../shared/screenNav'

/* four compact rows of phone screens, as the page is laid out */
const boxes: Box[] = Array.from({ length: 20 }, (_, n) => ({
  id: `s${n}`,
  x: (n % 5) * 470,
  y: Math.floor(n / 5) * 1000,
  width: 390,
  height: 844,
}))

/* every screen links to every other, the next ones on the main path: the worst table there is */
const tables = new Map<string, ScreenNav>(
  boxes.map((b, n) => [
    b.id,
    {
      links: boxes.filter((o) => o !== b).map((o) => ({ to: o.id, main: true })),
      choices: n === 0 ? [{ question: 'New user?', options: [{ to: 's1', main: true }, { to: 's7' }] }] : [],
    },
  ]),
)

const samples = ({ curve: [a, b, c, d] }: NavArrow) =>
  Array.from({ length: 41 }, (_, i) => {
    const t = i / 40
    const u = 1 - t
    const at = (k: 'x' | 'y') => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * d[k]
    return { x: at('x'), y: at('y') }
  })

describe('default screen navigation view', () => {
  const view = defaultView(boxes, tables)

  it('draws the main path', () => {
    expect(view.arrows.length).toBeGreaterThan(15)
    expect(view.nodes).toHaveLength(1)
  })

  it('puts no arrow under a screen', () => {
    for (const arrow of view.arrows)
      for (const p of samples(arrow))
        expect(boxes.some((b) => p.x > b.x && p.x < b.x + b.width && p.y > b.y && p.y < b.y + b.height)).toBe(false)
  })

  it('keeps every arrow within the gap to a neighbouring screen or row', () => {
    for (const { curve } of view.arrows)
      expect(Math.hypot(curve[3].x - curve[0].x, curve[3].y - curve[0].y)).toBeLessThanOrEqual(156)
  })

  it('crosses no two arrows', () => {
    const lines = view.arrows.map(samples)
    const side = (p: Point, q: Point, r: Point) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x))
    type Point = { x: number; y: number }
    lines.forEach((one, i) => {
      for (const other of lines.slice(i + 1))
        for (let a = 1; a < one.length; a++)
          for (let b = 1; b < other.length; b++) {
            const cross =
              side(one[a - 1]!, one[a]!, other[b - 1]!) * side(one[a - 1]!, one[a]!, other[b]!) < 0 &&
              side(other[b - 1]!, other[b]!, one[a - 1]!) * side(other[b - 1]!, other[b]!, one[a]!) < 0
            expect(cross).toBe(false)
          }
    })
  })

  it('shows what it does not draw as chips', () => {
    expect(view.chips.get('s0')!.map((l) => l.to)).toContain('s19')
  })

  it('shows every link of a focused screen, in and out', () => {
    const arrows = focusArrows(boxes, tables, new Set(['s7']))
    expect(arrows.filter((a) => a.from === 's7')).toHaveLength(19)
    expect(arrows.filter((a) => a.to === 's7')).toHaveLength(20)
  })
})

describe('readScreenNav', () => {
  const block = (json: string) => `<meta name="x"><script type="application/json" data-doop-nav>${json}</script>`

  it('reads a frame’s table and drops entries with no target', () => {
    expect(readScreenNav(block('{"group":"Home","links":[{"to":"a","main":true},{"label":"x"}]}'))).toEqual({
      group: 'Home',
      links: [{ to: 'a', label: undefined, main: true }],
      choices: [],
    })
  })

  it('is null for a frame with none or a broken one', () => {
    expect(readScreenNav('<div></div>')).toBeNull()
    expect(readScreenNav(block('{'))).toBeNull()
  })
})

describe('frame names and lone nodes', () => {
  const two: Box[] = [
    { id: 'top', x: 0, y: 0, width: 390, height: 844 },
    { id: 'low', x: 0, y: 1200, width: 390, height: 844 },
  ]
  const link = (to: string) => ({ group: 'G', links: [{ to, main: true }], choices: [] })
  const px = 6 // world units in a screen pixel: 16% zoom

  it.each([
    ['down', 'top', 'low'],
    ['up', 'low', 'top'],
  ])('keeps an arrow going %s off the name above the lower screen', (_, from, to) => {
    const [arrow] = defaultView(two, new Map([[from, link(to)]]), px).arrows
    const [start, , , end] = arrow!.curve
    expect(Math.max(start.y, end.y)).toBe(1200 - 24 * px)
    expect(Math.min(start.y, end.y)).toBe(844)
  })

  it('ties a node without an arrow to its screen with a stem', () => {
    const choices = [{ question: 'Done?', options: [{ to: 'low' }] }]
    const [node] = defaultView(two, new Map([['top', { links: [], choices }]]), px).nodes
    const [from, to] = node!.stem!
    expect(from.y).toBe(844)
    expect(to).toEqual(node!.at)
    expect(to.y - from.y).toBe(20 * px)
    expect(from.x).toBeGreaterThan(0)
    expect(from.x).toBeLessThan(390)
  })
})
