/* Pure helpers of the S4 real-path harness (CHE-13190, plan CHE-13044 r2, items 3 to 8). No browser, no I/O:
 * everything here is unit-tested in tests/mountZoomS4Lib.test.ts, so a wrong threshold or a wrong parse
 * shows up before an X99 run, not in its numbers. */

/** the crop a frame holds now, as `data-mount-crop` prints it: `x,y,width,height@scale` */
export interface CropAttr {
  x: number
  y: number
  width: number
  height: number
  scale: number
}

export function parseCropAttr(attr: string | null | undefined): CropAttr | null {
  if (!attr) return null
  const m = /^(-?[\d.]+),(-?[\d.]+),([\d.]+),([\d.]+)@([\d.]+)$/.exec(attr.trim())
  if (!m) return null
  const [x, y, width, height, scale] = m.slice(1).map(Number) as [number, number, number, number, number]
  if (![x, y, width, height, scale].every(Number.isFinite)) return null
  return { x, y, width, height, scale }
}

/** device pixels the crop costs: the controller's own rule (`w x h x scale^2 x dpr^2`, neutralMountBridge `cropCost`) */
export function cropCostPx(crop: CropAttr, dpr: number): number {
  return crop.width * crop.height * crop.scale * crop.scale * dpr * dpr
}

/** The budget the controller keeps (neutralMountBridge `MOUNT_CROP_BUDGET_PX`), in megapixels. */
export const CROP_BUDGET_MP = 48

/** total cost of every crop attribute value, in megapixels (null attributes count 0) */
export function totalCropMegapixels(attrs: (string | null)[], dpr: number): number {
  let px = 0
  for (const a of attrs) {
    const c = parseCropAttr(a)
    if (c) px += cropCostPx(c, dpr)
  }
  return px / 1e6
}

export type Raw = { data: Uint8Array | Uint8ClampedArray; width: number; height: number; channels: 3 | 4 }

/** Rec. 601 luma of one pixel */
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b

function lumaPlane(img: Raw): Float64Array {
  const out = new Float64Array(img.width * img.height)
  for (let i = 0; i < out.length; i++) {
    const o = i * img.channels
    out[i] = luma(img.data[o]!, img.data[o + 1]!, img.data[o + 2]!)
  }
  return out
}

/**
 * Mean structural similarity of two same-size images on luma: 8 x 8 windows, stride 4, the usual constants
 * (K1 0.01, K2 0.03, L 255). 1 means identical. Throws on a size mismatch, because comparing a frame export
 * with an image of another size is the finding itself, not a number.
 */
export function ssim(a: Raw, b: Raw): number {
  if (a.width !== b.width || a.height !== b.height)
    throw new Error(`size differs: ${a.width}x${a.height} vs ${b.width}x${b.height}`)
  const la = lumaPlane(a)
  const lb = lumaPlane(b)
  const C1 = (0.01 * 255) ** 2
  const C2 = (0.03 * 255) ** 2
  const WIN = 8
  const STRIDE = 4
  const w = a.width
  const h = a.height
  if (w < WIN || h < WIN) throw new Error(`image smaller than the ${WIN}px window: ${w}x${h}`)
  let total = 0
  let count = 0
  for (let y = 0; y + WIN <= h; y += STRIDE) {
    for (let x = 0; x + WIN <= w; x += STRIDE) {
      let sa = 0
      let sb = 0
      for (let j = 0; j < WIN; j++)
        for (let i = 0; i < WIN; i++) {
          const k = (y + j) * w + x + i
          sa += la[k]!
          sb += lb[k]!
        }
      const n = WIN * WIN
      const ma = sa / n
      const mb = sb / n
      let va = 0
      let vb = 0
      let cov = 0
      for (let j = 0; j < WIN; j++)
        for (let i = 0; i < WIN; i++) {
          const k = (y + j) * w + x + i
          const da = la[k]! - ma
          const db = lb[k]! - mb
          va += da * da
          vb += db * db
          cov += da * db
        }
      va /= n - 1
      vb /= n - 1
      cov /= n - 1
      total += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2))
      count++
    }
  }
  return total / count
}

/** share of pixels whose RGB differs between two same-size images */
export function changedShare(a: Raw, b: Raw): number {
  if (a.width !== b.width || a.height !== b.height)
    throw new Error(`size differs: ${a.width}x${a.height} vs ${b.width}x${b.height}`)
  let changed = 0
  const n = a.width * a.height
  for (let i = 0; i < n; i++) {
    const oa = i * a.channels
    const ob = i * b.channels
    if (a.data[oa] !== b.data[ob] || a.data[oa + 1] !== b.data[ob + 1] || a.data[oa + 2] !== b.data[ob + 2]) changed++
  }
  return changed / n
}

export type Rgb = [number, number, number]

/** `#rgb`, `#rrggbb` or `rgb(r, g, b)` / `rgba(r, g, b, a)`; null for anything else, and for a transparent colour */
export function parseColor(text: string): Rgb | null {
  const t = text.trim().toLowerCase()
  let m = /^#([0-9a-f]{3})$/.exec(t)
  if (m) return [...m[1]!].map((c) => parseInt(c + c, 16)) as Rgb
  m = /^#([0-9a-f]{6})$/.exec(t)
  if (m) return [0, 2, 4].map((i) => parseInt(m![1]!.slice(i, i + 2), 16)) as Rgb
  const f = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+%?))?\s*\)$/.exec(t)
  if (f) {
    const alpha = f[4] === undefined ? 1 : f[4].endsWith('%') ? parseFloat(f[4]) / 100 : parseFloat(f[4])
    if (alpha === 0) return null
    return [Number(f[1]), Number(f[2]), Number(f[3])]
  }
  return null
}

/**
 * Cells of `cell` x `cell` device pixels that are entirely `color` (each channel within `tolerance`). A burst
 * frame with more such cells than the settled picture of the same view has a part the mount has not drawn
 * and nothing underneath it: a blank area.
 */
export function blankCells(img: Raw, color: Rgb, cell: number, tolerance = 2): number {
  let blank = 0
  for (let y = 0; y + cell <= img.height; y += cell) {
    for (let x = 0; x + cell <= img.width; x += cell) {
      let all = true
      for (let j = 0; j < cell && all; j++)
        for (let i = 0; i < cell; i++) {
          const o = ((y + j) * img.width + x + i) * img.channels
          if (
            Math.abs(img.data[o]! - color[0]) > tolerance ||
            Math.abs(img.data[o + 1]! - color[1]) > tolerance ||
            Math.abs(img.data[o + 2]! - color[2]) > tolerance
          ) {
            all = false
            break
          }
        }
      if (all) blank++
    }
  }
  return blank
}

/** the share of pixels that have the most common colour: 1 for an empty (single colour) picture */
export function dominantShare(img: Raw): number {
  const counts = new Map<number, number>()
  const n = img.width * img.height
  let best = 0
  for (let i = 0; i < n; i++) {
    const o = i * img.channels
    const key = (img.data[o]! << 16) | (img.data[o + 1]! << 8) | img.data[o + 2]!
    const c = (counts.get(key) ?? 0) + 1
    counts.set(key, c)
    if (c > best) best = c
  }
  return best / n
}

/** `VmRSS` of a `/proc/<pid>/status` text, in kB; null when absent */
export function parseVmRssKb(status: string): number | null {
  const m = /^VmRSS:\s+(\d+)\s*kB/m.exec(status)
  return m ? Number(m[1]) : null
}

/** the parent pid of a `/proc/<pid>/stat` line (the command may hold spaces and parentheses) */
export function parsePpid(stat: string): number | null {
  const close = stat.lastIndexOf(')')
  if (close < 0) return null
  const rest = stat.slice(close + 2).split(' ')
  const ppid = Number(rest[1])
  return Number.isFinite(ppid) ? ppid : null
}

/** pids under `root` (children, grandchildren, ...) from a pid -> ppid table, `root` excluded */
export function descendants(table: ReadonlyMap<number, number>, root: number): number[] {
  const out: number[] = []
  const queue = [root]
  while (queue.length) {
    const p = queue.shift()!
    for (const [pid, ppid] of table) {
      if (ppid !== p) continue
      out.push(pid)
      queue.push(pid)
    }
  }
  return out
}

/** a Chrome child started as `--type=gpu-process`, from its `/proc/<pid>/cmdline` (NUL separated) */
export function isGpuProcess(cmdline: string): boolean {
  return /(^|\0|\s)--type=gpu-process(\0|\s|$)/.test(cmdline)
}

/** a region in the frame's own dp, `x,y,width,height` */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** "x,y,width,height" with a width and height above 0; an error naming `label` otherwise */
export function parseRect(raw: string, label: string): Rect {
  const n = raw.split(',').map((v) => Number(v.trim()))
  if (n.length !== 4 || !n.every(Number.isFinite) || n[2]! <= 0 || n[3]! <= 0)
    throw new Error(`${label} is invalid (${JSON.stringify(raw)}): give "x,y,width,height" in the frame's dp`)
  return { x: n[0]!, y: n[1]!, width: n[2]!, height: n[3]! }
}

export const rectCenter = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })

/** `1600%` -> 16, `334` -> 3.34; null when it is not a positive percent */
export function parsePercent(text: string): number | null {
  const m = /^\s*([\d.]+)\s*%?\s*$/.exec(text)
  if (!m) return null
  const v = Number(m[1])
  return Number.isFinite(v) && v > 0 ? v / 100 : null
}

export const percentText = (zoom: number) => `${Math.round(zoom * 100)}%`

/** `1920x1080` -> window size */
export function parseWindow(text: string): { width: number; height: number } {
  const m = /^(\d+)x(\d+)$/.exec(text.trim())
  if (!m) throw new Error(`window ${JSON.stringify(text)} is not WIDTHxHEIGHT`)
  return { width: Number(m[1]), height: Number(m[2]) }
}

export interface PanPlan {
  /** css px the camera moves per second */
  speed: number
  /** css px in total over the run */
  distance: number
}

/**
 * Plan of a vertical pan that starts with the frame's top at the window's top: about one visible window height
 * per second for `seconds`, cut so the frame's bottom never passes the window's bottom (past it the
 * measure would see the canvas, not the mount).
 */
export function planPan(frameHeightPx: number, windowHeight: number, seconds: number): PanPlan {
  const travel = Math.max(0, frameHeightPx - windowHeight)
  const speed = Math.min(windowHeight, travel / seconds)
  return { speed, distance: speed * seconds }
}

/** Pearson-free summary used in the printed values */
export function summarize(values: number[]): { min: number; max: number; mean: number; n: number } {
  if (values.length === 0) return { min: NaN, max: NaN, mean: NaN, n: 0 }
  let min = Infinity
  let max = -Infinity
  let sum = 0
  for (const v of values) {
    if (v < min) min = v
    if (v > max) max = v
    sum += v
  }
  return { min, max, mean: sum / values.length, n: values.length }
}

/**
 * One compositor frame per fixed `slotMs` slot over `slots` slots: the index of the first arrival inside each slot,
 * or null for a slot with none. Coverage is then the number of non-null slots, so the frames that are analysed and
 * the frames that are counted are the same ones (arrival times in ms from the first wheel).
 */
export function pickSlotFrames(arrivals: number[], slots: number, slotMs: number): (number | null)[] {
  const picked: (number | null)[] = Array.from({ length: slots }, () => null)
  arrivals.forEach((t, i) => {
    if (t < 0 || t >= slots * slotMs) return
    const s = Math.floor(t / slotMs)
    if (picked[s] === null) picked[s] = i
  })
  return picked
}

export interface CreatedBlob {
  /** page clock (performance.now ms) when URL.createObjectURL was called */
  t: number
  type: string
  width: number
  height: number
}

/**
 * The keep-alive cache (`setMountSnapshot`, behind `getMountSnapshotUrl`) is module-private, so the page cannot read
 * it. Its entry is made by one `URL.createObjectURL(png)` of a scale-1 capture (`captureMountSnapshot`); the
 * backdrop path (`NeutralMountFrame`) also makes object URLs, at scale 2. So a new cache entry after `armedAt` is an
 * image blob made at or after it whose width is `expectedWidth` (the frame at scale 1) within `tolerance`, and a
 * scale-2 backdrop blob never matches.
 */
export function keepAliveEntries(
  blobs: CreatedBlob[],
  armedAt: number,
  expectedWidth: number,
  tolerance = 0.1,
): CreatedBlob[] {
  return blobs.filter(
    (b) =>
      b.t >= armedAt && b.type.startsWith('image/') && Math.abs(b.width - expectedWidth) <= expectedWidth * tolerance,
  )
}
