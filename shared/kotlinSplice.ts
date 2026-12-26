/* Writing Kotlin back formatted without touching the rest of the file: only the statements that hold a code change
   are taken from the formatter's output, everything else stays the original file byte for byte. The formatter may
   move whitespace and trailing commas only, so both texts are compared as their significant tokens and the line
   breaks Kotlin reads: `return⏎x()` is not `return x()`. */
import { tokenizeKotlin } from './kotlinSyntax.ts'

interface Token {
  text: string
  start: number
  end: number
  /** The line break ahead of this token is part of the code. */
  brk: boolean
}

/** Tokens `a0..a1` of the old list became `b0..b1` of the new one. */
interface Hunk {
  a0: number
  a1: number
  b0: number
  b1: number
}

const PIECE = /\s+|`[^`\n]*`|\w+|\?\.|\?:|::|->|&&|\|\||==|!=|<=|>=|\+=|-=|\+\+|--|\S/g
const CLOSERS = new Set([')', ']', '>', '->'])
const OPEN = new Set(['(', '[', '{'])
const CLOSE = new Set([')', ']', '}'])
/** A line ending in one of these, or starting with one of the next set, is the same statement as its neighbour. */
const CONTINUES_AFTER = new Set('. ?. ?: :: = + - * / % && || == != <= >= += -= , ( [ : by'.split(' '))
const CONTINUES_BEFORE = new Set('. ?. ?: && || ) ] = : { else =='.split(' '))
/* A break between two statements of a block is code unless one side cannot end or begin a statement. A wrongly
   counted one only makes a formatter answer go unused; a missed one loses an edit. */
const NEVER_ENDS = new Set([...CONTINUES_AFTER, '{', ';', '->', '<', 'else'])
const NEVER_STARTS = new Set([...CONTINUES_BEFORE, '}', ',', ';', '>', '->', 'as', 'catch', 'finally'])
const JUMPS = new Set(['return', 'break', 'continue'])
/* stdlib and Compose infix functions; a project's own only costs an unused formatter answer */
const INFIX = new Set('to and or xor shl shr ushr until downTo step zip then provides'.split(' '))
/* ponytail: the token diff is quadratic; past this it takes the whole changed middle as one change */
const MAX_DIFF_CELLS = 4_000_000

function significant(source: string): Token[] {
  const out: Token[] = []
  const push = (text: string, start: number, end = start + text.length) => {
    /* a trailing comma says nothing, so adding or dropping one is not a change */
    if (CLOSERS.has(text) && out[out.length - 1]?.text === ',') out.pop()
    out.push({ text, start, end, brk: false })
  }
  let offset = 0
  for (const { kind, text } of tokenizeKotlin(source)) {
    if (kind === 'plain' || kind === 'type') {
      for (const piece of text.matchAll(PIECE)) {
        if (piece[0].trim()) push(piece[0], offset + piece.index)
      }
    } else if (kind === 'comment') {
      /* a block comment is re-indented with the code around it */
      push(text.replace(/\r?\n[ \t]*/g, '\n'), offset, offset + text.length)
    } else push(text, offset)
    offset += text.length
  }
  markBreaks(source, out)
  return out
}

/** Whether `tokens[k]` is the last one of an annotation: `@Name`, `@a.Name(…)`. A `return@label` is not one. */
function endsAnnotation(tokens: Token[], k: number): boolean {
  let i = k
  if (tokens[i]?.text === ')') {
    for (let depth = 0; i >= 0; i--) {
      if (tokens[i]!.text === ')') depth++
      else if (tokens[i]!.text === '(' && --depth === 0) break
    }
    i--
  }
  while (tokens[i - 1]?.text === '.') i -= 2
  /* the highlighter reads an annotation as one token; the `@` of a label is a piece of its own */
  return /^@./.test(tokens[i]?.text ?? '')
}

/** Whether `tokens[k]` is an infix function waiting for its right side: a value stands on its line before it. */
function awaitsOperand(tokens: Token[], k: number): boolean {
  const name = tokens[k]!
  const left = tokens[k - 1]?.text ?? ''
  return INFIX.has(name.text) && !name.brk && !JUMPS.has(left) && /^[\w`"')\]}]/.test(left)
}

function markBreaks(source: string, tokens: Token[]): void {
  const code = tokens.filter((t) => !t.text.startsWith('//') && !t.text.startsWith('/*'))
  const open: string[] = []
  code.forEach((token, i) => {
    const before = code[i - 1]
    const inside = open[open.length - 1]
    /* inside `()` and `[]` Kotlin reads no line breaks */
    if (before && inside !== '(' && inside !== '[' && source.slice(before.end, token.start).includes('\n')) {
      const jumps = JUMPS.has(before.text) || (code[i - 2]?.text === '@' && JUMPS.has(code[i - 3]?.text ?? ''))
      token.brk = jumps
        ? token.text !== '}' && token.text !== ';'
        : !NEVER_ENDS.has(before.text) &&
          !NEVER_STARTS.has(token.text) &&
          !/^@./.test(token.text) &&
          !endsAnnotation(code, i - 1) &&
          !awaitsOperand(code, i - 1)
    }
    if (OPEN.has(token.text)) open.push(token.text)
    else if (CLOSE.has(token.text)) open.pop()
  })
}

const same = (a: Token, b: Token) => a.text === b.text && a.brk === b.brk

const sameTokens = (a: Token[], b: Token[]) => a.length === b.length && a.every((t, i) => same(t, b[i]!))

/** True when two texts differ in layout only. */
export const sameCode = (a: string, b: string): boolean => sameTokens(significant(a), significant(b))

function diff(a: Token[], b: Token[]): Hunk[] {
  let head = 0
  while (head < a.length && head < b.length && same(a[head]!, b[head]!)) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && same(a[a.length - 1 - tail]!, b[b.length - 1 - tail]!))
    tail++
  const n = a.length - head - tail
  const m = b.length - head - tail
  if (n === 0 && m === 0) return []
  if (n === 0 || m === 0 || n * m > MAX_DIFF_CELLS)
    return takeBreaks(a, b, [{ a0: head, a1: head + n, b0: head, b1: head + m }])
  /* longest common subsequence of the middle, filled from the end so it can be walked forwards */
  const width = m + 1
  const length = new Uint16Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      length[i * width + j] = same(a[head + i]!, b[head + j]!)
        ? length[(i + 1) * width + j + 1]! + 1
        : Math.max(length[(i + 1) * width + j]!, length[i * width + j + 1]!)
    }
  }
  const hunks: Hunk[] = []
  let open: Hunk | null = null
  for (let i = 0, j = 0; i < n || j < m;) {
    if (i < n && j < m && same(a[head + i]!, b[head + j]!)) {
      if (open) hunks.push(open)
      open = null
      i++
      j++
      continue
    }
    open ??= { a0: head + i, a1: head + i, b0: head + j, b1: head + j }
    if (j >= m || (i < n && length[(i + 1) * width + j]! >= length[i * width + j + 1]!)) open.a1 = head + ++i
    else open.b1 = head + ++j
  }
  if (open) hunks.push(open)
  return takeBreaks(a, b, hunks)
}

/** A hunk whose first line break changed starts a token earlier, so the gap ahead of it is written too. */
function takeBreaks(a: Token[], b: Token[], hunks: Hunk[]): Hunk[] {
  for (const hunk of hunks) {
    const first = a[hunk.a0]
    if (hunk.a0 > 0 && hunk.b0 > 0 && first && b[hunk.b0] && first.brk !== b[hunk.b0]!.brk) {
      hunk.a0--
      hunk.b0--
    }
  }
  return hunks
}

/** Whether token `k` opens a statement: after `{`, `;` or `->`, or on a new line that does not carry the last one on. */
function startsStatement(source: string, tokens: Token[], k: number): boolean {
  const before = tokens[k - 1]
  const at = tokens[k]
  if (!before) return true
  if (before.text === '{' || before.text === ';' || before.text === '->') return true
  if (!at || !source.slice(before.end, at.start).includes('\n')) return false
  return !CONTINUES_AFTER.has(before.text) && !CONTINUES_BEFORE.has(at.text)
}

/** A pure insertion or deletion can sit at several equal positions; move it to the one that starts a statement. */
function slide(hunk: Hunk, source: string, tokens: Token[], side: 'a' | 'b'): void {
  const [from, to] = side === 'a' ? (['a0', 'a1'] as const) : (['b0', 'b1'] as const)
  while (
    hunk[from] > 0 &&
    !startsStatement(source, tokens, hunk[from]) &&
    same(tokens[hunk[from] - 1]!, tokens[hunk[to] - 1]!)
  ) {
    hunk.a0--
    hunk.a1--
    hunk.b0--
    hunk.b1--
  }
}

/** The inside of the innermost `{}` block around `from..to`, or the whole file. */
function enclosingBlock(tokens: Token[], from: number, to: number): [number, number] {
  let start = 0
  for (let i = from - 1, depth = 0; i >= 0; i--) {
    if (tokens[i]!.text === '}') depth++
    else if (tokens[i]!.text === '{' && depth-- === 0) {
      start = i + 1
      break
    }
  }
  let end = tokens.length
  for (let i = to, depth = 0; i < tokens.length; i++) {
    if (tokens[i]!.text === '{') depth++
    else if (tokens[i]!.text === '}' && depth-- === 0) {
      end = i
      break
    }
  }
  return [start, end]
}

/** The statements of the changed text that hold `b0..b1`, cut before a trailing lambda the change is not inside. */
function statementsAround(source: string, tokens: Token[], { b0, b1 }: Hunk): [number, number] {
  const [start, end] = enclosingBlock(tokens, b0, b1)
  /* a block written on one line is laid out again as a whole, braces included */
  if (start > 0 && end < tokens.length && !source.slice(tokens[start - 1]!.start, tokens[end]!.end).includes('\n'))
    return statementsAround(source, tokens, { a0: 0, a1: 0, b0: start - 1, b1: end + 1 })
  const starts: number[] = [start]
  for (let i = start, depth = 0; i < end; i++) {
    if (i > start && depth === 0 && startsStatement(source, tokens, i)) starts.push(i)
    const text = tokens[i]!.text
    if (OPEN.has(text)) depth++
    else if (CLOSE.has(text)) depth--
  }
  const from = starts.filter((s) => s <= b0).pop() ?? start
  const to = starts.find((s) => s >= Math.max(b1, from + 1)) ?? end
  for (let i = from, depth = 0; i < to; i++) {
    const text = tokens[i]!.text
    if (text === '{' && depth === 0 && i >= b1 && i > from) return [from, i + 1]
    if (OPEN.has(text)) depth++
    else if (CLOSE.has(text)) depth--
  }
  return [from, to]
}

/** The token ranges of the changed text to take from the formatter, merged where they meet. */
function units(original: string, a: Token[], changed: string, b: Token[], hunks: Hunk[]): [number, number][] {
  const ranges = hunks.map((hunk): [number, number] => {
    if (hunk.b0 === hunk.b1) {
      slide(hunk, original, a, 'a')
      const next = a[hunk.a1]
      /* whole statements removed: nothing is left to format */
      if (
        startsStatement(original, a, hunk.a0) &&
        (!next || next.text === '}' || startsStatement(original, a, hunk.a1))
      )
        return [hunk.b0, hunk.b0]
    } else if (hunk.a0 === hunk.a1) slide(hunk, changed, b, 'b')
    const [from, to] = statementsAround(changed, b, hunk)
    return [Math.min(from, hunk.b0), Math.max(to, hunk.b1)]
  })
  for (let i = 0; i < ranges.length;) {
    const [from, to] = ranges[i]!
    const reach = hunks.findIndex((h) => h.b0 < to && h.b1 > from && (h.b0 < from || h.b1 > to))
    if (reach >= 0) ranges[i] = [Math.min(from, hunks[reach]!.b0), Math.max(to, hunks[reach]!.b1)]
    else if (i + 1 < ranges.length && ranges[i + 1]![0] < to) {
      ranges[i] = [Math.min(from, ranges[i + 1]![0]), Math.max(to, ranges[i + 1]![1])]
      ranges.splice(i + 1, 1)
    } else i++
  }
  return ranges
}

const indentAt = (source: string, offset: number) =>
  /^[ \t]*/.exec(source.slice(source.lastIndexOf('\n', offset - 1) + 1))![0]

/** `source.slice(start, end)` moved from one indent to another; line breaks inside strings and comments are kept. */
function reindent(
  source: string,
  tokens: Token[],
  [start, end]: [number, number],
  [from, to]: [string, string],
  crlf: boolean,
): string {
  const shift = (gap: string) => {
    const moved = gap.replace(new RegExp(`\\n(?!\\r?\\n)${from}`, 'g'), `\n${to}`)
    return crlf ? moved.replace(/\r?\n/g, '\r\n') : moved.replace(/\r\n/g, '\n')
  }
  let out = ''
  let at = start
  for (const token of tokens) {
    if (token.start < start || token.end > end) continue
    out += shift(source.slice(at, token.start)) + source.slice(token.start, token.end)
    at = token.end
  }
  return out + shift(source.slice(at, end))
}

/**
 * `changed` written into `original`: the statements holding a code change come from `formatted` (the formatter's
 * reading of `changed`), the rest of `original` stays byte for byte. A formatter answer that changes the code is not
 * used. Returns `original` when only the layout differs.
 */
export function spliceFormatted(original: string, changed: string, formatted: string): string {
  const a = significant(original)
  const b = significant(changed)
  if (sameTokens(a, b)) return original
  const source = sameTokens(b, significant(formatted)) ? formatted : changed
  const f = source === changed ? b : significant(formatted)
  const hunks = diff(a, b)
  const ranges = units(original, a, changed, b, hunks)
  /* the formatter may answer in other line endings than the file has */
  const crlf = original.includes('\r\n')
  let result = original
  for (const [from, to] of [...ranges].reverse()) {
    const delta = (h: Hunk) => h.b1 - h.b0 - (h.a1 - h.a0)
    let oFrom = from
    let oTo = to
    for (const h of hunks) {
      if (h.b1 < from || (h.b1 === from && h.b0 < from)) oFrom -= delta(h)
      if (h.b1 <= to) oTo -= delta(h)
    }
    if (from === to) {
      result = result.slice(0, a[oFrom - 1]?.end ?? 0) + result.slice(a[oTo - 1]?.end ?? 0)
    } else if (oFrom === oTo) {
      const at = a[oFrom - 1]?.end ?? 0
      const start = f[from - 1]?.end ?? 0
      const indents: [string, string] = [indentAt(source, start), indentAt(original, at)]
      const text = reindent(source, f, [start, f[to - 1]!.end], indents, crlf)
      result = result.slice(0, at) + text + result.slice(at)
    } else {
      const start = a[oFrom]!.start
      const indents: [string, string] = [indentAt(source, f[from]!.start), indentAt(original, start)]
      const text = reindent(source, f, [f[from]!.start, f[to - 1]!.end], indents, crlf)
      result = result.slice(0, start) + text + result.slice(a[oTo - 1]!.end)
    }
  }
  if (sameTokens(significant(result), b)) return result
  return source === changed ? changed : spliceFormatted(original, changed, changed)
}

/** Lines `first..last` (1-based) of `from` as lines of `to`, the same code laid out differently. */
export function mapLines(from: string, to: string, first: number, last: number): [number, number] {
  const a = significant(from)
  const b = significant(to)
  if (!sameTokens(a, b)) return [first, last]
  const lineOf = (source: string, offset: number) => source.slice(0, offset).split('\n').length
  const head = a.findIndex((t) => lineOf(from, t.start) >= first)
  const tail = a.map((t) => lineOf(from, t.start) <= last).lastIndexOf(true)
  if (head < 0 || tail < head) return [first, last]
  return [lineOf(to, b[head]!.start), lineOf(to, b[tail]!.start)]
}
