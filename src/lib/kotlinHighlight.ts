/** A small, dependency-free Kotlin tokenizer for the mount Code tab. One linear pass; no regex backtracking. */

export type KotlinTokenKind =
  'plain' | 'keyword' | 'annotation' | 'type' | 'composable' | 'function' | 'modifier' | 'string' | 'number' | 'comment'

export interface KotlinToken {
  text: string
  kind: KotlinTokenKind
}

const KEYWORDS = new Set(
  (
    'abstract actual annotation as break by catch class companion const constructor continue crossinline data ' +
    'do else enum expect external false final finally for fun get if import in infix init inline inner ' +
    'interface internal is it lateinit noinline null object open operator out override package private ' +
    'protected public reified return sealed set super suspend this throw true try typealias val value var vararg when while where'
  ).split(' '),
)

const isIdentStart = (c: string) => /[A-Za-z_]/.test(c)
const isIdentPart = (c: string) => /[A-Za-z0-9_]/.test(c)
const isDigit = (c: string) => c >= '0' && c <= '9'
const isUpper = (c: string) => c >= 'A' && c <= 'Z'

function skipSpaces(src: string, from: number, newlines: boolean): number {
  let i = from
  while (i < src.length && (src[i] === ' ' || src[i] === '\t' || (newlines && (src[i] === '\n' || src[i] === '\r'))))
    i++
  return i
}

/** Tokenize the whole source, then split it at newlines so each entry is one line (tokens concatenate back to it). */
export function highlightKotlin(src: string): KotlinToken[][] {
  const flat: KotlinToken[] = []
  const push = (text: string, kind: KotlinTokenKind) => {
    if (!text) return
    const last = flat[flat.length - 1]
    if (last && last.kind === kind && kind === 'plain') last.text += text
    else flat.push({ text, kind })
  }

  let i = 0
  /** inside a `Modifier.a().b()` chain; ends once nothing but whitespace separates the chain from a non-`.` token */
  let chain = false
  let depth = 0
  while (i < src.length) {
    const c = src[i]!
    const next = src[i + 1]
    if (c === '/' && next === '/') {
      let j = i
      while (j < src.length && src[j] !== '\n') j++
      push(src.slice(i, j), 'comment')
      i = j
    } else if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2)
      const j = end === -1 ? src.length : end + 2
      push(src.slice(i, j), 'comment')
      i = j
    } else if (c === '"' && src.startsWith('"""', i)) {
      const end = src.indexOf('"""', i + 3)
      const j = end === -1 ? src.length : end + 3
      push(src.slice(i, j), 'string')
      i = j
    } else if (c === '"' || c === "'") {
      let j = i + 1
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1
      j = Math.min(src.length, src[j] === c ? j + 1 : j)
      push(src.slice(i, j), 'string')
      i = j
    } else if (c === '@' && next !== undefined && isIdentStart(next)) {
      let j = i + 1
      while (j < src.length && (isIdentPart(src[j]!) || src[j] === ':')) j++
      push(src.slice(i, j), 'annotation')
      i = j
    } else if (isDigit(c)) {
      let j = i + 1
      while (j < src.length && /[0-9A-Za-z_.]/.test(src[j]!)) {
        /* `8.dp` is a number then a member access, not one literal */
        if (src[j] === '.' && !isDigit(src[j + 1] ?? '')) break
        j++
      }
      push(src.slice(i, j), 'number')
      i = j
    } else if (isIdentStart(c)) {
      let j = i + 1
      while (j < src.length && isIdentPart(src[j]!)) j++
      const word = src.slice(i, j)
      const after = src[skipSpaces(src, j, false)]
      const prev = flat[flat.length - 1]
      const member = prev?.kind === 'plain' && /\.\s*$/.test(prev.text)
      let kind: KotlinTokenKind
      if (word === 'Modifier' && !member) {
        kind = 'modifier'
        chain = true
        depth = 0
      } else if (chain && member && depth === 0) {
        kind = 'modifier'
      } else if (KEYWORDS.has(word) && !member) {
        kind = 'keyword'
      } else if (isUpper(word[0]!)) {
        /* `: Int {` and `-> Unit {` name a type; only a bare `Name(` or `Name {` is a composable call */
        const typed = prev?.kind === 'plain' && /(:|->)\s*$/.test(prev.text)
        kind = !typed && (after === '(' || after === '{') ? 'composable' : 'type'
      } else if (after === '(' || (after === '{' && !member)) {
        kind = 'function'
      } else {
        kind = 'plain'
      }
      if (chain && kind !== 'modifier' && depth === 0) chain = false
      push(word, kind)
      i = j
    } else {
      if (chain) {
        if (c === '(' || c === '[' || c === '{') depth++
        else if (c === ')' || c === ']' || c === '}') depth = Math.max(0, depth - 1)
        if (depth === 0 && c !== '.' && !/\s/.test(c) && c !== '(' && c !== ')' && c !== '[' && c !== ']') chain = false
        if (depth === 0 && (c === ')' || c === ']')) {
          /* a call just closed: the chain goes on only if a `.` comes next, even across lines */
          const k = skipSpaces(src, i + 1, true)
          if (src[k] !== '.' && src[k] !== '?') chain = false
        }
      }
      push(c, 'plain')
      i++
    }
  }

  const lines: KotlinToken[][] = [[]]
  for (const token of flat) {
    const parts = token.text.split('\n')
    parts.forEach((part, idx) => {
      if (idx > 0) lines.push([])
      if (part) lines[lines.length - 1]!.push({ text: part, kind: token.kind })
    })
  }
  return lines
}
