import { describe, expect, it } from 'vitest'
import {
  buildSymbolMap,
  extractDefinitions,
  formatBreadcrumb,
  identifierAt,
  resolveDefinition,
} from '../src/lib/mountCodeNav'
import type { MountComponent } from '../src/lib/neutralMountBridge'

const SCREEN = `package demo

@Composable
fun Screen() {
  Header("a")
  ProductCard()
}
`
const COMPONENTS = `@Composable
fun Header(title: String) { Text(title) }

@Composable
fun ProductCard(modifier: Modifier = Modifier) {}
private fun <T> List<T>.second(): T = this[1]
class Store
`
const comp = (over: Partial<MountComponent>): MountComponent => ({
  id: 'c',
  name: 'C',
  sourceFile: 'X.kt',
  line: 1,
  shared: false,
  instanceCount: 1,
  instanceNodeIds: [],
  internalNodeIds: [],
  editableProps: [],
  ...over,
})

describe('CHE-12504 Go to Definition symbols', () => {
  it('extracts fun/class/object/interface definitions with 1-based lines', () => {
    const defs = extractDefinitions('Components.kt', COMPONENTS)
    expect(defs.map((d) => [d.name, d.line])).toEqual([
      ['Header', 2],
      ['ProductCard', 5],
      ['second', 6],
      ['Store', 7],
    ])
    expect(defs[0]).toMatchObject({ filePath: 'Components.kt' })
  })

  it('resolves a call across files from parsed sources', () => {
    const map = buildSymbolMap([], { 'Screen.kt': SCREEN, 'Components.kt': COMPONENTS })
    expect(resolveDefinition(map, 'Header', 'Screen.kt')).toMatchObject({ filePath: 'Components.kt', line: 2 })
    expect(resolveDefinition(map, 'Screen', 'Components.kt')).toMatchObject({ filePath: 'Screen.kt', line: 4 })
    expect(resolveDefinition(map, 'Nope', 'Screen.kt')).toBeNull()
  })

  it('falls back to components[] for files that are not loaded yet', () => {
    const map = buildSymbolMap([comp({ name: 'Badge', sourceFile: 'Badge.kt', line: 9 })], { 'Screen.kt': SCREEN })
    expect(resolveDefinition(map, 'Badge', 'Screen.kt')).toEqual({ name: 'Badge', filePath: 'Badge.kt', line: 9 })
  })

  it('prefers a definition in the current file, then a parsed one over a component entry', () => {
    const map = buildSymbolMap([comp({ name: 'Header', sourceFile: 'Old.kt', line: 99 })], {
      'Components.kt': COMPONENTS,
      'Screen.kt': 'fun Header() {}\n',
    })
    expect(resolveDefinition(map, 'Header', 'Screen.kt')).toMatchObject({ filePath: 'Screen.kt', line: 1 })
    expect(resolveDefinition(map, 'Header', 'Other.kt')).toMatchObject({ filePath: 'Components.kt', line: 2 })
  })

  it('finds the identifier under a text offset', () => {
    const src = 'Text(title, Modifier.padding(8.dp))'
    expect(identifierAt(src, 1)).toBe('Text')
    expect(identifierAt(src, 4)).toBe('Text')
    expect(identifierAt(src, 22)).toBe('padding')
    expect(identifierAt(src, 11)).toBeNull()
    expect(identifierAt('a  b', 2)).toBeNull()
  })

  it('formats the breadcrumb with base names', () => {
    expect(
      formatBreadcrumb([
        { filePath: 'src/ui/Screen.kt', line: 42 },
        { filePath: 'src/ui/Components.kt', line: 18 },
      ]),
    ).toBe('Screen.kt:42 → Components.kt:18')
    expect(formatBreadcrumb([])).toBe('')
  })
})
