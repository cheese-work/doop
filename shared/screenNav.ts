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
/* screen pixels: a frame's name strip, a node's stem, the space between stacked nodes, and the
 * shortest arrow that still shows on both sides of a node */
const NAME = 24
const STEM = 20
const APART = 24
const ROOM = 40

/** A short curve between the facing edges of neighbours, over clear ground; null when the two
 *  overlap, or are further apart than a screen across or half a screen down. A curve between rows
 *  stops above the lower screen's name, but keeps a few screen pixels of itself. */
function neighbourCurve(a: Box, b: Box, boxes: Box[], px: number): Curve | null {
  const top = Math.max(a.y, b.y)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  const left = Math.max(a.x, b.x)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const across = bottom > top
  const rows = Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height)
  const name = Math.min(NAME * px, Math.max(rows - 4 * px, rows / 2))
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
    const curve = to && link.main ? neighbourCurve(from, to, boxes, px) : null
    if (!curve || arrows.some((a) => overlaps(hull(a.curve), hull(curve)))) return
    const arrow = { from: from.id, to: link.to, curve }
    arrows.push(arrow)
    return arrow
  }
  const lone: { box: Box; choice: NavChoice }[] = []
  /* a node's line is a stem from a screen edge inwards, so it reaches no neighbour and no name */
  const stemmed = (from: string, choice: NavChoice, root: Point, at: Point) =>
    nodes.push({ from, choice, at, stem: [root, at] })
  for (const box of boxes) {
    const table = tables.get(box.id)
    if (!table) continue
    for (const choice of table.choices) {
      const main = choice.options.find((o) => o.main)
      const arrow = main && draw(box, main)
      if (!arrow) lone.push({ box, choice })
      else if (length(arrow.curve) >= ROOM * px) nodes.push({ from: box.id, choice, at: middle(arrow.curve) })
      else stemmed(box.id, choice, arrow.curve[0], inwards(arrow.curve, STEM * px))
    }
    const rest = table.links.filter((l) => byId.has(l.to) && !draw(box, l))
    if (rest.length) chips.set(box.id, rest)
  }
  /* a choice with no arrow climbs its screen's right edge, into the first free place */
  for (const { box, choice } of lone) {
    const x = box.x + box.width
    let y = box.y + box.height - STEM * px
    const taken = () =>
      nodes.some((n) => Math.abs(n.at.x - (x - STEM * px)) < APART * px && Math.abs(n.at.y - y) < APART * px)
    while (taken() && y - APART * px > box.y) y -= APART * px
    stemmed(box.id, choice, { x, y }, { x: x - STEM * px, y })
  }
  return { arrows, chips, nodes }
}

/** How far right of `minX` a group's title starts, so that no arrow into the row at `top` runs
 *  through it; `width` is the title's in screen pixels. */
export function titleLeft(arrows: NavArrow[], minX: number, top: number, width: number, px: number) {
  const ends = arrows
    .flatMap((a) => [a.curve[0], a.curve[3]])
    .filter((p) => p.y < top && p.y >= top - (NAME + STEM) * px)
    .map((p) => p.x)
    .sort((a, b) => a - b)
  let left = minX
  for (const x of ends) if (x >= left - 8 * px && x <= left + (width + 8) * px) left = x + 8 * px
  return left - minX
}

const length = ([a, , , d]: Curve) => Math.hypot(d.x - a.x, d.y - a.y)

/** The point `by` behind a curve's start, on the screen it leaves. */
function inwards([a, , , d]: Curve, by: number): Point {
  const scale = by / length([a, a, d, d])
  return { x: a.x - (d.x - a.x) * scale, y: a.y - (d.y - a.y) * scale }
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
