import { describe, expect, it } from 'vitest'
import { highlightKotlin, type KotlinToken } from '../src/lib/kotlinHighlight'

const flat = (src: string) => highlightKotlin(src).flat()
const kindOf = (tokens: KotlinToken[], text: string) => tokens.find((t) => t.text === text)?.kind

describe('CHE-12504 Kotlin tokenizer', () => {
  it('keeps every character: joining tokens per line gives the source back', () => {
    const src = [
      'package a.b',
      '@Composable',
      'fun Screen(title: String = "hi $x", n: Int = 0x1F) {',
      '  /* block',
      '     comment */',
      '  Text(title, modifier = Modifier.padding(8.dp).fillMaxWidth()) // tail',
      '  val raw = """a',
      'b"""',
      '}',
    ].join('\n')
    const lines = highlightKotlin(src)
    expect(lines.map((l) => l.map((t) => t.text).join(''))).toEqual(src.split('\n'))
  })

  it('classifies keywords, annotations, types, strings, numbers and comments', () => {
    const t = flat(
      '@Composable @Immutable\nfun Greeting(name: String): Int { return 42 + 1.5f } // done\nval s = "a\\"b"',
    )
    expect(kindOf(t, '@Composable')).toBe('annotation')
    expect(kindOf(t, '@Immutable')).toBe('annotation')
    expect(kindOf(t, 'fun')).toBe('keyword')
    expect(kindOf(t, 'return')).toBe('keyword')
    expect(kindOf(t, 'String')).toBe('type')
    expect(kindOf(t, 'Int')).toBe('type')
    expect(kindOf(t, '42')).toBe('number')
    expect(kindOf(t, '1.5f')).toBe('number')
    expect(kindOf(t, '// done')).toBe('comment')
    expect(kindOf(t, '"a\\"b"')).toBe('string')
  })

  it('tells composable calls (Capitalized) from plain function calls', () => {
    const t = flat('Column { Text("x"); remember { 1 }; helper(2) }')
    expect(kindOf(t, 'Text')).toBe('composable')
    expect(kindOf(t, 'Column')).toBe('composable')
    expect(kindOf(t, 'helper')).toBe('function')
  })

  it('marks Modifier.* chains, including across lines, and stops after the chain', () => {
    const t = flat('val m = Modifier\n  .padding(8.dp)\n  .fillMaxWidth()\nval other = foo.bar(1)')
    expect(kindOf(t, 'Modifier')).toBe('modifier')
    expect(kindOf(t, 'padding')).toBe('modifier')
    expect(kindOf(t, 'fillMaxWidth')).toBe('modifier')
    expect(kindOf(t, 'bar')).toBe('function')
  })

  it('does not treat keywords or comment markers inside strings/comments as code', () => {
    const t = flat('val a = "fun // not a comment"\n/* val if */')
    expect(t.filter((x) => x.kind === 'comment').map((x) => x.text)).toEqual(['/* val if */'])
    expect(t.filter((x) => x.kind === 'keyword').map((x) => x.text)).toEqual(['val'])
  })

  it('handles a 3000-line file well inside one frame budget', () => {
    const src = Array.from({ length: 3000 }, (_, i) => `  Text("row ${i}", modifier = Modifier.padding(${i}.dp))`).join(
      '\n',
    )
    const start = performance.now()
    expect(highlightKotlin(src)).toHaveLength(3000)
    expect(performance.now() - start).toBeLessThan(100)
  })
})
