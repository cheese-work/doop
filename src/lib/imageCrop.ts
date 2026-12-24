/**
 * Resizing a pasted image the way Figma does. The image is a standalone canvas
 * element: a shell whose one layer is an `<img data-doop-drawing="image">`
 * placed by percentages of the shell.
 *
 * - A plain resize scales the whole image, its proportions locked as Figma
 *   locks an image's: every grip resizes it in proportion.
 * - Squish (⌃ on a Mac, which has no equivalent elsewhere) stretches the
 *   picture over its box (`object-fit: fill`), from any side.
 * - Crop (⌘ on a Mac, Ctrl elsewhere) keeps the image's box, and so the
 *   picture, where it is on the canvas while the shell's moved edges cut it
 *   or uncover more of it.
 *
 * A drag is planned here, outside any document: `imageShellBox` reads the image
 * at the press, `resizedImage` gives its box for each move, and `imageHtml`
 * writes the result once, at the release.
 */
import { DOOP_ATTR } from '../../shared/doopAttrs'
import { MOD_KEY } from './keys'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** The `<img>` box as fractions of its shell, and how the picture fits it. */
export interface ImageBox {
  left: number
  top: number
  width: number
  height: number
  /** its `object-fit` */
  fit?: string
  /** its `object-position` */
  position?: string
}

export type ImageResizeMode = 'crop' | 'squish' | null

const IS_MAC = MOD_KEY === '⌘'

/** What the modifiers held during an image resize ask for. */
export function imageResizeMode(e: Pick<MouseEvent, 'metaKey' | 'ctrlKey'>, mac: boolean = IS_MAC): ImageResizeMode {
  if (mac) {
    if (e.metaKey) return 'crop'
    if (e.ctrlKey) return 'squish'
    return null
  }
  return e.ctrlKey ? 'crop' : null
}

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html')
}

function serialize(doc: Document): string {
  return '<!doctype html>\n' + doc.documentElement.outerHTML
}

/** The one image of a standalone image shell, or null for anything else. */
function shellImage(doc: Document): HTMLImageElement | null {
  if (!doc.body.hasAttribute(DOOP_ATTR.canvasElement)) return null
  const layers = [...doc.body.children].filter((el) => !['STYLE', 'SCRIPT'].includes(el.tagName))
  const [only, ...rest] = layers
  if (!only || rest.length || only.tagName !== 'IMG' || only.getAttribute(DOOP_ATTR.drawing) !== 'image') return null
  return only as HTMLImageElement
}

/** A length as a fraction of `size`: `%`, `px` or a bare 0. */
function fraction(value: string, size: number, fallback: number): number | null {
  const v = value.trim()
  if (!v) return fallback
  const pct = /^(-?[\d.]+)%$/.exec(v)
  if (pct) return Number(pct[1]) / 100
  const px = /^(-?[\d.]+)(px)?$/.exec(v)
  if (px && size > 0) return Number(px[1]) / size
  return null
}

/** The image box of a standalone image shell at `frame`'s size, or null when
 *  the frame is not one or its image is placed some way this cannot read. */
export function imageShellBox(html: string, frame: Pick<Rect, 'width' | 'height'>): ImageBox | null {
  if (!html) return null
  const img = shellImage(parse(html))
  if (!img || img.style.position !== 'absolute') return null
  const left = fraction(img.style.left, frame.width, 0)
  const top = fraction(img.style.top, frame.height, 0)
  const width = fraction(img.style.width, frame.width, 1)
  const height = fraction(img.style.height, frame.height, 1)
  if (left === null || top === null || width === null || height === null || width <= 0 || height <= 0) return null
  return {
    left,
    top,
    width,
    height,
    fit: img.style.objectFit || undefined,
    position: img.style.objectPosition || undefined,
  }
}

/** The image's own inline styles (opacity, corner radius, filters…) keyed as
 *  React takes them, for drawing it outside its document while it is dragged. */
export function imageShellStyle(html: string): Record<string, string> {
  const img = html ? shellImage(parse(html)) : null
  const style: Record<string, string> = {}
  if (!img) return style
  for (const name of Array.from(img.style)) {
    const key = name.startsWith('--') ? name : name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
    style[key] = img.style.getPropertyValue(name)
  }
  return style
}

/** The image's `src`, for drawing it outside its document while it is dragged. */
export function imageShellSrc(html: string): string | null {
  return html ? (shellImage(parse(html))?.getAttribute('src') ?? null) : null
}

export interface Size {
  width: number
  height: number
}

/** The picture's own size in CSS px, once the browser has it. Asked at the
 *  press; a pasted picture is usually in the cache by then, and a caller asks
 *  again on each move until it answers. */
export function pictureSize(src: string | null): () => Size | null {
  if (!src) return () => null
  const probe = new Image()
  probe.src = src
  return () =>
    probe.naturalWidth && probe.naturalHeight ? { width: probe.naturalWidth, height: probe.naturalHeight } : null
}

const CENTRED = new Set(['', 'center', 'center center', '50% 50%', '50%'])

/** Where the picture itself is drawn, as fractions of the shell `size`, or
 *  null while that cannot be told (its size not loaded yet, or placed by an
 *  `object-position` this does not read). `fill` (the default) stretches it
 *  over the box; `contain`, `cover`, `none` and `scale-down` size it as CSS
 *  does and centre it. */
export function pictureBox(box: ImageBox, size: Size, natural: Size | null): ImageBox | null {
  const fit = box.fit || 'fill'
  if (fit === 'fill') return box
  if (!natural || natural.width <= 0 || natural.height <= 0 || size.width <= 0 || size.height <= 0) return null
  if (!CENTRED.has((box.position ?? '').trim())) return null
  const w = box.width * size.width
  const h = box.height * size.height
  const fitted = (scale: number) => ({ width: natural.width * scale, height: natural.height * scale })
  const contain = fitted(Math.min(w / natural.width, h / natural.height))
  const drawn =
    fit === 'contain'
      ? contain
      : fit === 'cover'
        ? fitted(Math.max(w / natural.width, h / natural.height))
        : fit === 'none'
          ? natural
          : fit === 'scale-down'
            ? contain.width < natural.width
              ? contain
              : natural
            : null
  if (!drawn) return null
  return {
    ...box,
    left: box.left + (w - drawn.width) / 2 / size.width,
    top: box.top + (h - drawn.height) / 2 / size.height,
    width: drawn.width / size.width,
    height: drawn.height / size.height,
  }
}

/** The image box that keeps the picture where it was on the canvas when its
 *  shell goes from `from` to `to`, both turned by `rotation` degrees about
 *  their centres: the new box's corner is found in the old box's own axes,
 *  where the picture's offsets are measured. */
export function croppedBox(box: ImageBox, from: Rect, to: Rect, rotation = 0): ImageBox {
  const rad = (-rotation * Math.PI) / 180
  const cx = to.x + to.width / 2 - (from.x + from.width / 2)
  const cy = to.y + to.height / 2 - (from.y + from.height / 2)
  /* the shift of the centre, in the frame's own axes */
  const dx = cx * Math.cos(rad) - cy * Math.sin(rad)
  const dy = cx * Math.sin(rad) + cy * Math.cos(rad)
  /* the new box's top-left corner, in the old box's own px */
  const ox = dx + (from.width - to.width) / 2
  const oy = dy + (from.height - to.height) / 2
  return {
    ...box,
    left: (box.left * from.width - ox) / to.width,
    top: (box.top * from.height - oy) / to.height,
    width: (box.width * from.width) / to.width,
    height: (box.height * from.height) / to.height,
  }
}

/** The image box for a shell that went from `from` to `to`, `start` being the
 *  box at the press: cropped, it stays put on the canvas, however it fits its
 *  picture; squished, the picture is stretched over its own box
 *  (`squishFrom`: `pictureBox` of the start, while it is known); otherwise
 *  the whole image scales with the shell, whose proportions a plain drag keeps
 *  (`keepsRatio`), so nothing about how it fits its picture changes. */
export function resizedImage(
  start: ImageBox,
  from: Rect,
  to: Rect,
  mode: ImageResizeMode,
  { rotation = 0, squishFrom = null }: { rotation?: number; squishFrom?: ImageBox | null } = {},
): ImageBox {
  if (mode === 'crop') return croppedBox(start, from, to, rotation)
  if (mode === 'squish') return { ...(squishFrom ?? start), fit: 'fill' }
  return start
}

/** A pasted image keeps its proportions on a plain drag, as in Figma, where
 *  an image's are locked: every grip scales the whole picture. Squish and crop
 *  are the ways to change its shape. */
export function keepsRatio(mode: ImageResizeMode): boolean {
  return mode === null
}

const pct = (n: number) => `${Number((n * 100).toFixed(4))}%`

/** The box as the CSS an `<img>` takes: percentages of its shell. */
export function imageBoxStyle(box: ImageBox): { left: string; top: string; width: string; height: string } {
  return { left: pct(box.left), top: pct(box.top), width: pct(box.width), height: pct(box.height) }
}

/** The shell's html with its image placed in `box`. A picture reaching past
 *  the shell is clipped by the document, which never scrolls to it. */
export function imageHtml(html: string, box: ImageBox): string {
  const doc = parse(html)
  const img = shellImage(doc)
  if (!img) return html
  const style = imageBoxStyle(box)
  img.style.left = style.left
  img.style.top = style.top
  img.style.width = style.width
  img.style.height = style.height
  if (box.fit) img.style.objectFit = box.fit
  doc.documentElement.style.overflow = 'hidden'
  return serialize(doc)
}
