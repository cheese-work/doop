import { describe, expect, it } from 'vitest'
import { isKotlinLanguage, tokenizeKotlin } from '../src/lib/codeSyntax'

describe('codeSyntax Kotlin lexer', () => {
  const byKind = (src: string, kind: string) =>
    tokenizeKotlin(src)
      .filter((t) => t.kind === kind)
      .map((t) => t.text)

  it('detects Kotlin by language tag or .kt/.kts extension when language is empty', () => {
    expect(isKotlinLanguage('kotlin', 'Screen.txt')).toBe(true)
    expect(isKotlinLanguage('KT', 'Screen')).toBe(true)
    expect(isKotlinLanguage('kts', 'build.gradle.kts')).toBe(true)
    expect(isKotlinLanguage('', 'DailyCheckin.kt')).toBe(true)
    expect(isKotlinLanguage('', 'settings.gradle.kts')).toBe(true)
    expect(isKotlinLanguage('text', 'DailyCheckin.kt')).toBe(false)
    expect(isKotlinLanguage('html', 'index.html')).toBe(false)
  })

  it('preserves verbatim code units across tricky strings, nested comments, Unicode and unterminated literals', () => {
    const cases = [
      '',
      '/* outer /* inner */ still comment */ val x = 1',
      '/* unterminated /* nested',
      'val a = """raw\n"quoted"\n""""',
      'val b = """"""',
      'val c = "a ${if (ok) "b ${1 + 2}" else "c"} d"',
      'val d = "unterminated line\nval next = 2',
      "val ch = '\\'' + '\\\\' + 'x'",
      'val vn = "Điểm danh 🔥🪙 日本語" // chú thích 🚀',
      'val long = "' + 'z'.repeat(500) + '"',
    ]
    for (const src of cases) {
      expect(
        tokenizeKotlin(src)
          .map((t) => t.text)
          .join(''),
      ).toBe(src)
    }
    expect(byKind(cases[1]!, 'comment')).toEqual(['/* outer /* inner */ still comment */'])
    expect(byKind(cases[1]!, 'keyword')).toEqual(['val'])
    expect(byKind(cases[3]!, 'string')).toEqual(['"""raw\n"quoted"\n""""'])
    expect(byKind(cases[5]!, 'string')).toEqual(['"a ${if (ok) "b ${1 + 2}" else "c"} d"'])
    expect(byKind(cases[6]!, 'keyword')).toEqual(['val', 'val'])
    expect(byKind(cases[7]!, 'string')).toEqual(["'\\''", "'\\\\'", "'x'"])
  })

  it('distinguishes annotations vs labels, member calls vs soft keywords, and numbers vs dp units', () => {
    const src = [
      '@file:Suppress("UNUSED")',
      '@Composable',
      'data class DayItem(val data: Int) {',
      '  val state by remember { mutableStateOf(0xFF_0A) }',
      '  val size = 16.dp + 1.5f + 0b1010L + 1e-3',
      '  fun run() { list.open(); return@run }',
      '}',
    ].join('\n')
    expect(
      tokenizeKotlin(src)
        .map((t) => t.text)
        .join(''),
    ).toBe(src)
    expect(byKind(src, 'annotation')).toEqual(['@file:Suppress', '@Composable'])
    expect(byKind(src, 'keyword')).toEqual(['data', 'class', 'val', 'val', 'by', 'val', 'fun', 'return'])
    expect(byKind(src, 'number')).toEqual(['0xFF_0A', '16', '1.5f', '0b1010L', '1e-3'])
    expect(byKind(src, 'type')).toEqual(['DayItem', 'Int'])
  })

  it('tokenizes a 150 KB Kotlin file in linear time', () => {
    const big = Array.from({ length: 2500 }, (_, i) => `val line${i} = "hello ${i}" // note ${i}\n`).join('')
    const t0 = performance.now()
    const tokens = tokenizeKotlin(big)
    expect(performance.now() - t0).toBeLessThan(250)
    expect(tokens.map((t) => t.text).join('')).toBe(big)
  })
})
