import type { MountComponent } from './neutralMountBridge'

export type KotlinTokenKind = 'plain' | 'keyword' | 'annotation' | 'type' | 'modifier' | 'string' | 'number' | 'comment'

export interface KotlinToken {
  text: string
  start: number
  end: number
  kind: KotlinTokenKind
}

export interface KotlinSymbol {
  name: string
  filePath: string
  line: number
  kind: 'function' | 'type' | 'component'
}

const KEYWORDS = new Set([
  'as',
  'break',
  'class',
  'continue',
  'data',
  'else',
  'enum',
  'false',
  'for',
  'fun',
  'if',
  'in',
  'interface',
  'is',
  'null',
  'object',
  'package',
  'private',
  'protected',
  'public',
  'return',
  'sealed',
  'super',
  'this',
  'throw',
  'true',
  'try',
  'typealias',
  'val',
  'var',
  'when',
  'while',
])

const DECLARATION = /\b(?:fun|class|object|interface|typealias)\s+([A-Za-z_][\w]*)/g
const COMPLEX_DECLARATION = /\b(?:data|sealed|enum)\s+(?:class|interface)\s+([A-Za-z_][\w]*)/g
const IDENTIFIER = /^[A-Za-z_][\w]*$/
const NUMBER = /^(?:0[xX][\da-fA-F]+|0[bB][01]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[fFL]?)$/

function token(kind: KotlinTokenKind, source: string, start: number, end: number): KotlinToken {
  return { kind, text: source.slice(start, end), start, end }
}

function isIdentifierStart(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z_]/.test(char)
}

function isIdentifierPart(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z0-9_]/.test(char)
}

function readQuoted(source: string, start: number, quote: '"' | "'"): number {
  let escaped = false
  for (let i = start + 1; i < source.length; i += 1) {
    const char = source[i]
    if (escaped) {
      escaped = false
    } else if (char === '\\') {
      escaped = true
    } else if (char === quote) {
      return i + 1
    }
  }
  return source.length
}

function extendModifierChain(source: string, start: number, end: number): number {
  if (source.slice(start, end) !== 'Modifier') return end
  let cursor = end
  while (source[cursor] === '.') {
    const nameStart = cursor + 1
    if (!isIdentifierStart(source[nameStart])) break
    cursor = nameStart + 1
    while (isIdentifierPart(source[cursor])) cursor += 1
  }
  return cursor
}

export function tokenizeKotlin(source: string): KotlinToken[] {
  const tokens: KotlinToken[] = []
  let index = 0

  while (index < source.length) {
    const char = source[index]!
    if (/\s/.test(char)) {
      let end = index + 1
      while (/\s/.test(source[end] ?? '')) end += 1
      tokens.push(token('plain', source, index, end))
      index = end
      continue
    }

    if (source.startsWith('//', index)) {
      const end = source.indexOf('\n', index)
      const next = end === -1 ? source.length : end
      tokens.push(token('comment', source, index, next))
      index = next
      continue
    }
    if (source.startsWith('/*', index)) {
      const end = source.indexOf('*/', index + 2)
      const next = end === -1 ? source.length : end + 2
      tokens.push(token('comment', source, index, next))
      index = next
      continue
    }
    if (char === '"' || char === "'") {
      const end = readQuoted(source, index, char)
      tokens.push(token('string', source, index, end))
      index = end
      continue
    }
    if (char === '@' && isIdentifierStart(source[index + 1])) {
      let end = index + 2
      while (isIdentifierPart(source[end])) end += 1
      tokens.push(token('annotation', source, index, end))
      index = end
      continue
    }
    if (isIdentifierStart(char) || /\d/.test(char) || (char === '.' && /\d/.test(source[index + 1] ?? ''))) {
      let end = index + 1
      while (isIdentifierPart(source[end])) end += 1
      if (char === '.' && /\d/.test(source[index + 1] ?? '')) {
        while (/[\d.eE+-]/.test(source[end] ?? '')) end += 1
      }
      const text = source.slice(index, end)
      if (NUMBER.test(text)) tokens.push(token('number', source, index, end))
      else if (KEYWORDS.has(text)) tokens.push(token('keyword', source, index, end))
      else {
        const chainEnd = extendModifierChain(source, index, end)
        tokens.push(
          token(
            chainEnd === end ? (text[0] === text[0]?.toUpperCase() ? 'type' : 'plain') : 'modifier',
            source,
            index,
            chainEnd,
          ),
        )
        end = chainEnd
      }
      index = end
      continue
    }

    tokens.push(token('plain', source, index, index + 1))
    index += 1
  }
  return tokens
}

function addDeclarationSymbols(source: string, filePath: string, symbols: Map<string, KotlinSymbol>): void {
  const add = (name: string, index: number, kind: KotlinSymbol['kind']) => {
    if (!symbols.has(name)) symbols.set(name, { name, filePath, line: sourceLineAt(source, index), kind })
  }
  for (const match of source.matchAll(DECLARATION)) {
    add(match[1]!, match.index ?? 0, match[0]!.startsWith('fun') ? 'function' : 'type')
  }
  for (const match of source.matchAll(COMPLEX_DECLARATION)) add(match[1]!, match.index ?? 0, 'type')
}

export function buildKotlinSymbolMap(
  sources: readonly { filePath: string; content: string }[],
  components: readonly MountComponent[] = [],
): Map<string, KotlinSymbol> {
  const symbols = new Map<string, KotlinSymbol>()
  for (const source of sources) addDeclarationSymbols(source.content, source.filePath, symbols)
  for (const component of components) {
    if (!component.name || !component.sourceFile || !component.line || symbols.has(component.name)) continue
    symbols.set(component.name, {
      name: component.name,
      filePath: component.sourceFile,
      line: component.line,
      kind: 'component',
    })
  }
  return symbols
}

export function findKotlinSymbolAtOffset(
  source: string,
  offset: number,
  symbols: ReadonlyMap<string, KotlinSymbol>,
): KotlinSymbol | null {
  const clamped = Math.max(0, Math.min(offset, source.length))
  let start = clamped
  let end = clamped
  while (start > 0 && isIdentifierPart(source[start - 1])) start -= 1
  while (end < source.length && isIdentifierPart(source[end])) end += 1
  const name = source.slice(start, end)
  return IDENTIFIER.test(name) ? (symbols.get(name) ?? null) : null
}

export function sourceLineAt(source: string, offset: number): number {
  return source.slice(0, Math.max(0, Math.min(offset, source.length))).split('\n').length
}
