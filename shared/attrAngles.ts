import { DOOP_ATTR } from './doopAttrs.ts'
import { htmlTokens } from './htmlTokens.ts'

/**
 * `<` and `>` inside an attribute's value, the one thing two serializers of the same DOM write
 * differently. The HTML Standard's serializer escapes them (`class="[&amp;&gt;svg]:size-4"`)
 * since 2025, and so do current browsers and parse5 from 8.1; parse5 up to 8.0 and older
 * browsers left them as they are (`class="[&amp;>svg]:size-4"`). Both read back as the same
 * value, and Doop holds markup written each way: frames, component templates and overrides
 * stored before the server's serializer changed, and whatever an agent or an older browser sends.
 *
 * What is written is whatever the serializer of the day gives (the escaped form now), and nothing
 * stored is rewritten for it: text of the old form becomes the new one when its element is next
 * serialized. So wherever serialized markup is compared as text with markup kept from earlier
 * (a main against its component's stored template, a definition against its published copy, a
 * fingerprint against a kept one), it is compared in one form, `comparableMarkup`.
 *
 * Read with shared/htmlTokens.ts, whose simplification applies: markup inside an SVG `<title>` or
 * `<style>` is taken for raw text and left as it is, so two such texts compare as different.
 */

const isSpace = (code: number) => code === 32 || code === 9 || code === 10 || code === 12 || code === 13

interface QuotedValue {
  /** the tag it is in, and its attribute, both in ASCII lowercase */
  tag: string
  name: string
  /** the value, between its quotes */
  start: number
  end: number
}

/* every quoted attribute value of the start tag from `start` to `end` */
function* valuesInTag(html: string, tag: string, start: number, end: number): Generator<QuotedValue> {
  let value = false
  let nameStart = -1
  let nameEnd = -1
  let inName = false
  /* the tokenizer's rule (shared/htmlTokens.ts): a quote opens a value only right after `=` */
  for (let i = start + 1 + tag.length; i < end - 1; i++) {
    const code = html.charCodeAt(i)
    if (value && (code === 34 || code === 39)) {
      const close = html.indexOf(html[i]!, i + 1)
      if (close === -1 || close >= end) return
      yield { tag, name: html.slice(nameStart, nameEnd).toLowerCase(), start: i + 1, end: close }
      i = close
      value = false
      inName = false
    } else if (code === 61 /* = */ || isSpace(code)) {
      if (inName) nameEnd = i
      inName = false
      if (code === 61) value = true
    } else {
      value = false
      if (!inName) nameStart = i
      inName = true
    }
  }
}

/** Every quoted attribute value that holds an `&`, in document order. Text, comments and raw text
 *  (a script's source, a stylesheet) hold none: there an escape is content. */
function* valuesWithEscapes(html: string): Generator<QuotedValue> {
  /* the next `&` at or after the tag being read: most tags hold none and are not walked */
  let amp = html.indexOf('&')
  for (const token of htmlTokens(html)) {
    if (amp === -1) return
    if (token.kind !== 'tag' || token.closing) continue
    if (amp < token.start) amp = html.indexOf('&', token.start)
    if (amp === -1 || amp >= token.end) continue
    for (const value of valuesInTag(html, token.name, token.start, token.end)) {
      if (amp < value.start) amp = html.indexOf('&', value.start)
      if (amp === -1) return
      if (amp < value.end) yield value
    }
  }
}

const ESCAPED_ANGLE = /&(lt|gt);/g

const withLiteralAngles = (value: string) => value.replace(ESCAPED_ANGLE, (_, name) => (name === 'lt' ? '<' : '>'))

/* the attributes the component engine keeps markup in, as JSON: an instance's overrides on its
   root, and a `<doop-use>`'s in a template, a slot or a frame at rest */
const holdsOverrides = (value: QuotedValue) =>
  value.name === DOOP_ATTR.overrides || (value.tag === 'doop-use' && value.name === 'overrides')

const ENTITIES: Record<string, string> = {
  amp: '&',
  quot: '"',
  lt: '<',
  gt: '>',
  nbsp: '\u00a0',
  apos: "'",
  '#39': "'",
}
const KNOWN_ENTITY = /&(amp|quot|lt|gt|nbsp|apos|#39);/g
const OTHER_AMPERSAND = /&(?!(?:amp|quot|lt|gt|nbsp|apos|#39);)/

type Json = Record<string, unknown>
const isRecord = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value)

/* overrides by part, as shared/components.ts has them (`PartOverride`): `html` and `slot` are
   markup, `use` is a nested instance's own overrides */
function comparableParts(parts: Json): Json {
  const out: Json = {}
  for (const [key, part] of Object.entries(parts)) {
    if (!isRecord(part)) {
      out[key] = part
      continue
    }
    const next: Json = { ...part }
    if (typeof part.html === 'string') next.html = comparableMarkup(part.html)
    if (typeof part.slot === 'string') next.slot = comparableMarkup(part.slot)
    if (isRecord(part.use) && isRecord(part.use.parts))
      next.use = { ...part.use, parts: comparableParts(part.use.parts) }
    out[key] = next
  }
  return out
}

/**
 * An overrides attribute's value with the markup inside it comparable too. That markup was
 * serialized on its own and then escaped again as part of this value, so its escapes are one
 * level down (`&amp;gt;`) and are only told from text by reading it: the value is decoded, its
 * `html` and `slot` strings made comparable, and it is written back as parse5 8.0 escaped a value.
 * Undefined for a value that is not such JSON (an agent's hand-written one, mid-edit).
 */
function comparableOverridesValue(raw: string, quote: string): string | undefined {
  if (OTHER_AMPERSAND.test(raw)) return undefined
  let parts: unknown
  try {
    parts = JSON.parse(raw.replace(KNOWN_ENTITY, (_, name: string) => ENTITIES[name]!))
  } catch {
    return undefined
  }
  if (!isRecord(parts)) return undefined
  return JSON.stringify(comparableParts(parts))
    .replace(/&/g, '&amp;')
    .replace(/\u00a0/g, '&nbsp;')
    .replace(quote === '"' ? /"/g : /'/g, quote === '"' ? '&quot;' : '&#39;')
}

/**
 * Markup in the one form it is compared in: every `&lt;` and `&gt;` of a quoted attribute value as
 * the character itself, in the markup an overrides attribute holds too, and nothing else touched.
 * Two serializations of one DOM that differ only in that escaping give the same text. It is what
 * parse5 wrote up to 8.0, so a fingerprint taken of it equals one kept from then. For comparing
 * and fingerprinting only: never stored.
 */
export function comparableMarkup(html: string): string {
  let out = ''
  let from = 0
  for (const value of valuesWithEscapes(html)) {
    const raw = html.slice(value.start, value.end)
    /* markup one level down shows as `&amp;`: without one there is none to read */
    const deep = holdsOverrides(value) && raw.includes('&amp;')
    const comparable =
      (deep ? comparableOverridesValue(raw, html[value.start - 1]!) : undefined) ?? withLiteralAngles(raw)
    if (comparable === raw) continue
    out += html.slice(from, value.start) + comparable
    from = value.end
  }
  return from ? out + html.slice(from) : html
}

/** Are these the same markup, however `<` and `>` in their attribute values are written? */
export function sameMarkup(a: string, b: string): boolean {
  return a === b || comparableMarkup(a) === comparableMarkup(b)
}

/** `sameMarkup`, for two lists of tags (a component's head tags). */
export function sameMarkupList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((tag, at) => sameMarkup(tag, b[at]!))
}

/**
 * `find` looked for in `html` with the attribute values of `html` unescaped: for text that has
 * `<` and `>` themselves where `html` has `&lt;` / `&gt;` in an attribute value (text an agent
 * copied before the markup was serialized again, or typed the way a class is written in code).
 * Answers how often it stands there and where the first one is, as offsets into `html` itself;
 * undefined when `html` holds no such escape or `find` is not there. One level only: markup
 * inside an overrides attribute is matched as it is written.
 */
export function findInComparable(
  html: string,
  find: string,
): { count: number; start: number; end: number } | undefined {
  if (!find || (!html.includes('&lt;') && !html.includes('&gt;'))) return undefined
  /* where each escape starts in `html`; each is three characters shorter once unescaped */
  const escapes: number[] = []
  let unescaped = ''
  let from = 0
  for (const value of valuesWithEscapes(html)) {
    /* within this value only: a search of `html` from here would run on to the next escape,
       however far off, for every value that has none */
    for (const match of html.slice(value.start, value.end).matchAll(ESCAPED_ANGLE)) {
      const at = value.start + match.index
      escapes.push(at)
      unescaped += html.slice(from, at) + (match[1] === 'lt' ? '<' : '>')
      from = at + 4
    }
  }
  if (!escapes.length) return undefined
  unescaped += html.slice(from)
  const first = unescaped.indexOf(find)
  if (first === -1) return undefined
  const inSource = (offset: number) => {
    let before = 0
    while (before < escapes.length && escapes[before]! - 3 * before < offset) before++
    return offset + 3 * before
  }
  return { count: unescaped.split(find).length - 1, start: inSource(first), end: inSource(first + find.length) }
}
