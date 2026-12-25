/* Navigation of a page of mounted screens (drawn by ScreenNavOverlay). A live app has no wiring to
 * scan, so each frame states its links: <script type="application/json" data-doop-nav>{…}</script> */

import { DOOP_ATTR } from './doopAttrs.ts'

const TABLE = new RegExp(`<script\\b[^>]*\\b${DOOP_ATTR.nav}\\b[^>]*>([\\s\\S]*?)</script>`, 'i')

/* `to` is a frame id; `main` marks the path drawn by default */
export type NavLink = { to: string; label?: string; main?: boolean }
type NavChoice = { question: string; options: NavLink[] }
export type ScreenNav = { group?: string; links: NavLink[]; choices: NavChoice[] }
export type Box = { id: string; x: number; y: number; width: number; height: number }
type Point = { x: number; y: number }
type Curve = [Point, Point, Point, Point]
export type NavArrow = { from: string; to: string; curve: Curve }
type Rect = Omit<Box, 'id'>
type Tables = ReadonlyMap<string, ScreenNav>

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object'
const list = (v: unknown) => (Array.isArray(v) ? v.filter(isObject) : [])
const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
const links = (v: unknown): NavLink[] =>
  list(v).flatMap((l) => {
    const to = text(l.to)
    return to ? [{ to, label: text(l.label), main: l.main === true }] : []
  })

export function readScreenNav(html: string): ScreenNav | null {
  const body = TABLE.exec(html)?.[1]
  let data: unknown
  try {
    data = JSON.parse(body ?? 'null')
  } catch {
    return null
  }
  if (!isObject(data)) return null
  const choices = list(data.choices).flatMap((c) => {
    const question = text(c.question)
    return question ? [{ question, options: links(c.options) }] : []
  })
  return { group: text(data.group), links: links(data.links), choices }
}

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

function hull(points: Curve): Rect {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x || 1, height: Math.max(...ys) - y || 1 }
}

const BOW = 14 // how far a main-path curve bows off the straight line, at most
/* screen pixels: what a frame's name takes above it, and how far a lone node hangs under its screen */
const NAME = 24
const STEM = 20

/** A short curve between the facing edges of neighbours, over clear ground; null when the two
 *  overlap, or are further apart than a screen across or half a screen down. A curve between rows
 *  stops above the lower screen's name, `name` world units tall. */
function neighbourCurve(a: Box, b: Box, boxes: Box[], name: number): Curve | null {
  const top = Math.max(a.y, b.y)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  const left = Math.max(a.x, b.x)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const across = bottom > top
  if (!across && right <= left) return null
  const forward = across ? b.x > a.x : b.y > a.y
  const start = across
    ? { x: forward ? a.x + a.width : a.x, y: (top + bottom) / 2 }
    : { x: (left + right) / 2, y: forward ? a.y + a.height : a.y - name }
  const end = across
    ? { x: forward ? b.x : b.x + b.width, y: start.y }
    : { x: start.x, y: forward ? b.y - name : b.y + b.height }
  const gap = (across ? end.x - start.x : end.y - start.y) * (forward ? 1 : -1)
  /* neighbours are judged by their screens alone, so zoom never changes who counts as one */
  const apart = gap + (across ? 0 : name)
  if (gap <= 0 || apart > (across ? Math.min(a.width, b.width) : Math.min(a.height, b.height) / 2)) return null
  const bow = Math.min(BOW, gap / 4)
  const at = (t: number) => ({
    x: start.x + (end.x - start.x) * t + (across ? 0 : bow),
    y: start.y + (end.y - start.y) * t - (across ? bow : 0),
  })
  const curve: Curve = [start, at(1 / 3), at(2 / 3), end]
  const area = hull(curve)
  return boxes.some((box) => overlaps(box, area)) ? null : curve
}

/** What a page shows with nothing selected: the main path between neighbours, no two curves
 *  meeting; every other link a chip on its screen; each if/else choice a node. `px` is the size
 *  of a screen pixel in world units. */
export function defaultView(boxes: Box[], tables: Tables, px = 1) {
  const byId = new Map(boxes.map((b) => [b.id, b]))
  const arrows: NavArrow[] = []
  const chips = new Map<string, NavLink[]>()
  const nodes: { from: string; choice: NavChoice; at: Point; stem?: [Point, Point] }[] = []
  const draw = (from: Box, link: NavLink): NavArrow | undefined => {
    const to = byId.get(link.to)
    const curve = to && link.main ? neighbourCurve(from, to, boxes, NAME * px) : null
    if (!curve || arrows.some((a) => overlaps(hull(a.curve), hull(curve)))) return
    const arrow = { from: from.id, to: link.to, curve }
    arrows.push(arrow)
    return arrow
  }
  for (const box of boxes) {
    const table = tables.get(box.id)
    if (!table) continue
    let loose = 0
    for (const choice of table.choices) {
      const main = choice.options.find((o) => o.main)
      const arrow = main && draw(box, main)
      if (arrow) {
        nodes.push({ from: box.id, choice, at: middle(arrow.curve) })
        continue
      }
      /* else hung under its screen, right of where an arrow leaves */
      const x = box.x + box.width * (0.75 - 0.25 * loose++)
      const root = { x, y: box.y + box.height }
      const at = { x, y: root.y + STEM * px }
      nodes.push({ from: box.id, choice, at, stem: [root, at] })
    }
    const rest = table.links.filter((l) => byId.has(l.to) && !draw(box, l))
    if (rest.length) chips.set(box.id, rest)
  }
  return { arrows, chips, nodes }
}

export function focusArrows(boxes: Box[], tables: Tables, focus: ReadonlySet<string>): NavArrow[] {
  const byId = new Map(boxes.map((b) => [b.id, b]))
  return boxes.flatMap((from) => {
    const table = tables.get(from.id)
    const all = table ? [...table.links, ...table.choices.flatMap((c) => c.options)] : []
    return all.flatMap((link) => {
      const to = byId.get(link.to)
      if (!to || to === from || !(focus.has(from.id) || focus.has(to.id))) return []
      return [{ from: from.id, to: to.id, curve: longCurve(from, to) }]
    })
  })
}

function longCurve(a: Box, b: Box): Curve {
  const way = b.x >= a.x ? 1 : -1
  /* a screen straight above or below is entered from the same side it is left */
  const stacked = Math.abs(b.x - a.x) < a.width / 2
  const start = { x: way > 0 ? a.x + a.width : a.x, y: a.y + a.height / 2 }
  const end = { x: way > 0 !== stacked ? b.x : b.x + b.width, y: b.y + b.height / 3 }
  const bend = Math.max(60, Math.abs(end.x - start.x) / 3) * way
  return [start, { x: start.x + bend, y: start.y }, { x: end.x - (stacked ? -bend : bend), y: end.y }, end]
}

const middle = ([a, b, c, d]: Curve): Point => ({
  x: (a.x + 3 * b.x + 3 * c.x + d.x) / 8,
  y: (a.y + 3 * b.y + 3 * c.y + d.y) / 8,
})

export const curvePath = ([a, b, c, d]: Curve) => `M ${a.x} ${a.y} C ${b.x} ${b.y}, ${c.x} ${c.y}, ${d.x} ${d.y}`
