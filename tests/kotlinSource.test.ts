import { describe, expect, it } from 'vitest'
import { buildKotlinSymbolMap, findKotlinSymbolAtOffset, sourceLineAt, tokenizeKotlin } from '../src/lib/kotlinSource'

describe('Kotlin source tooling', () => {
  it('tokenizes Compose syntax without losing source offsets', () => {
    const source = `// screen\n@Composable\nfun Screen(modifier: Modifier = Modifier.padding(8.dp)) {\n  val title = "Hello 42"\n  Text(title, color = Color(0xFF00FF00))\n}`
    const tokens = tokenizeKotlin(source)

    expect(tokens.find((token) => token.text === '// screen')).toMatchObject({ kind: 'comment' })
    expect(tokens.find((token) => token.text === '@Composable')).toMatchObject({ kind: 'annotation' })
    expect(tokens.find((token) => token.text === 'fun')).toMatchObject({ kind: 'keyword' })
    expect(tokens.find((token) => token.text === 'Modifier.padding')).toMatchObject({ kind: 'modifier' })
    expect(tokens.find((token) => token.text === 'Color')).toMatchObject({ kind: 'type' })
    expect(tokens.find((token) => token.text === '"Hello 42"')).toMatchObject({ kind: 'string' })
    expect(tokens.find((token) => token.text === '0xFF00FF00')).toMatchObject({ kind: 'number' })
    expect(source.slice(tokens[0]!.start, tokens[0]!.end)).toBe(tokens[0]!.text)
  })

  it('indexes declarations and served component definitions across files', () => {
    const screen = '@Composable\nfun Screen() { Header() }'
    const symbols = buildKotlinSymbolMap(
      [{ filePath: 'Screen.kt', content: screen }],
      [
        {
          id: 'header',
          name: 'Header',
          sourceFile: 'Components.kt',
          line: 18,
          shared: true,
          instanceCount: 1,
          instanceNodeIds: ['header-node'],
          internalNodeIds: [],
          editableProps: [],
        },
      ],
    )

    expect(symbols.get('Screen')).toMatchObject({ filePath: 'Screen.kt', line: 2 })
    expect(symbols.get('Header')).toMatchObject({ filePath: 'Components.kt', line: 18 })
    const offset = screen.indexOf('Header') + 2
    expect(findKotlinSymbolAtOffset(screen, offset, symbols)).toMatchObject({
      name: 'Header',
      filePath: 'Components.kt',
    })
    expect(sourceLineAt(screen, screen.indexOf('Header'))).toBe(2)
  })
})
