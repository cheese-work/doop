export type SyntaxTokenKind = 'plain' | 'keyword' | 'string' | 'comment' | 'annotation' | 'number' | 'type'
export interface SyntaxToken {
  kind: SyntaxTokenKind
  text: string
}

/** Above this size, Code falls back to plain text so multi-megabyte sources stay responsive. */
export const MAX_HIGHLIGHT_CHARS = 250_000

const KOTLIN_KEYWORDS = new Set(
  'abstract as break catch class companion const constructor continue crossinline do else enum false final finally for fun if import in infix init inline inner interface internal is lateinit noinline null object open operator override package private protected public reified return sealed super suspend tailrec this throw true try typealias typeof val var vararg when while'.split(
    ' ',
  ),
)
const RE = {
  lineComment: /\/\/[^\n]*/y,
  rawString: /"""[\s\S]*?(?:"""+|$)/y,
  char: /'(?:\\.|[^'\\\n])*'?/y,
  backtick: /`[^`\n]*`?/y,
  annotation: /@[A-Za-z_]\w*(?::[A-Za-z_]\w*)?/y,
  number: /0[xX][0-9a-fA-F_]+[uUlL]*|0[bB][01_]+[uUlL]*|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?[uUlLfF]*/y,
  ident: /[A-Za-z_]\w*/y,
}

export function isKotlinLanguage(language?: string | null, filePath?: string | null): boolean {
  const lang = (language ?? '').trim().toLowerCase()
  return lang === 'kotlin' || lang === 'kt' || lang === 'kts' || (lang === '' && /\.kts?$/i.test(filePath ?? ''))
}

const matchAt = (re: RegExp, src: string, i: number) => ((re.lastIndex = i), re.exec(src) ? re.lastIndex : -1)

function scanBlockComment(src: string, start: number): number {
  let i = start + 2
  for (let depth = 1; i < src.length && depth > 0;) {
    const pair = src.slice(i, i + 2)
    if (pair === '/*' || pair === '*/') {
      depth += pair === '/*' ? 1 : -1
      i += 2
    } else i++
  }
  return i
}

function scanDoubleQuoted(src: string, start: number): number {
  /* Iterative mode stack: -1 = inside "...", >=1 = brace depth inside "${...}". */
  const stack = [-1]
  let i = start + 1
  while (i < src.length && stack.length > 0) {
    const top = stack[stack.length - 1]!
    const ch = src[i]
    if (top === -1) {
      if (ch === '\\') i += i + 1 < src.length ? 2 : 1
      else if (ch === '$' && src[i + 1] === '{') {
        stack.push(1)
        i += 2
      } else {
        if (ch === '\n' && stack.length === 1) break
        if (ch === '"' || ch === '\n') stack.pop()
        i++
      }
    } else if (ch === "'") i = matchAt(RE.char, src, i)
    else if (ch === '/' && src[i + 1] === '*') i = scanBlockComment(src, i)
    else if (ch === '/' && src[i + 1] === '/') i = matchAt(RE.lineComment, src, i)
    else {
      if (ch === '"') stack.push(-1)
      else if (ch === '{') stack[stack.length - 1] = top + 1
      else if (ch === '}') {
        if (top === 1) stack.pop()
        else stack[stack.length - 1] = top - 1
      }
      i++
    }
  }
  return i
}

function readToken(src: string, i: number): [SyntaxTokenKind, number] {
  const ch = src[i]!
  const next = src[i + 1]
  if (ch === '/' && next === '/') return ['comment', matchAt(RE.lineComment, src, i)]
  if (ch === '/' && next === '*') return ['comment', scanBlockComment(src, i)]
  if (ch === '"' && next === '"' && src[i + 2] === '"') return ['string', matchAt(RE.rawString, src, i)]
  if (ch === '"') return ['string', scanDoubleQuoted(src, i)]
  if (ch === "'") return ['string', matchAt(RE.char, src, i)]
  if (ch === '`') return ['plain', matchAt(RE.backtick, src, i)]
  if (ch === '@' && (i === 0 || !/\w/.test(src[i - 1]!))) {
    const end = matchAt(RE.annotation, src, i)
    if (end > i) return ['annotation', end]
  }
  if (ch >= '0' && ch <= '9') return ['number', matchAt(RE.number, src, i)]
  const end = matchAt(RE.ident, src, i)
  if (end <= i) return ['plain', i + 1]
  const word = src.slice(i, end)
  const afterDot = i > 0 && src[i - 1] === '.'
  const softKw =
    !afterDot &&
    ((word === 'data' && /^\s+(?:class|object)\b/.test(src.slice(end, end + 24))) ||
      (word === 'by' && /^\s+/.test(src.slice(end, end + 4))))
  if ((!afterDot && KOTLIN_KEYWORDS.has(word)) || softKw) return ['keyword', end]
  return [ch >= 'A' && ch <= 'Z' && /[a-z]/.test(word) ? 'type' : 'plain', end]
}

/** Single-pass Kotlin lexer preserving every code unit verbatim: joining all tokens equals `source`. */
export function tokenizeKotlin(source: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = []
  for (let i = 0; i < source.length;) {
    const [kind, rawEnd] = readToken(source, i)
    const nextI = rawEnd > i ? rawEnd : i + 1
    const text = source.slice(i, nextI)
    const prev = tokens[tokens.length - 1]
    if (prev && prev.kind === kind) prev.text += text
    else tokens.push({ kind, text })
    i = nextI
  }
  return tokens
}
