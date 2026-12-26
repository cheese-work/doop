import { describe, expect, it } from 'vitest'
import { mapLines, sameCode, spliceFormatted } from '../shared/kotlinSplice'

/* hand-laid: the second call and the padding in `Footer` are not what a formatter would write */
const FILE = `package demo

@Composable
fun Screen(items: List<String>) {
    Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
        Title( "Kept   as typed" ,size=1 )
        Text(text = "Pay", color = Color.Red)
        Spacer(Modifier.height(8.dp))
    }
}

fun Footer( )   = Unit
`

const PAY = 'Text(text = "Pay", color = Color.Red)'
const LONG = 'Text(text = "Pay now", color = Color.Red, maxLines = 1, style = typography.labelLarge)'
const LONG_FORMATTED = `Text(
            text = "Pay now",
            color = Color.Red,
            maxLines = 1,
            style = typography.labelLarge,
        )`

/* what a formatter answers: the whole file laid out again, the changed call included */
const reformatted = (changed: string) =>
  changed
    .replace('Title( "Kept   as typed" ,size=1 )', 'Title("Kept   as typed", size = 1)')
    .replace('fun Footer( )   = Unit', 'fun Footer() = Unit')
    .replace('Modifier.fillMaxSize().padding(16.dp)', 'Modifier\n        .fillMaxSize()\n        .padding(16.dp)')

describe('spliceFormatted', () => {
  it('takes only the changed call from the formatter and keeps every other byte', () => {
    const changed = FILE.replace(PAY, LONG)
    const formatted = reformatted(changed).replace(LONG, LONG_FORMATTED)
    expect(spliceFormatted(FILE, changed, formatted)).toBe(FILE.replace(PAY, LONG_FORMATTED))
  })

  it('formats an added statement and keeps the rest', () => {
    const changed = FILE.replace(PAY, `${PAY}\n        Icon( Icons.Add,null )`)
    const formatted = reformatted(changed).replace('Icon( Icons.Add,null )', 'Icon(Icons.Add, null)')
    expect(spliceFormatted(FILE, changed, formatted)).toBe(FILE.replace(PAY, `${PAY}\n        Icon(Icons.Add, null)`))
  })

  it('removes a deleted statement and its line only', () => {
    const changed = FILE.replace(`        ${PAY}\n`, '')
    expect(spliceFormatted(FILE, changed, reformatted(changed))).toBe(changed)
  })

  it('formats the changed head of a call without its trailing lambda body', () => {
    const changed = FILE.replace('padding(16.dp)', 'padding(24.dp)')
    const formatted = changed.replace(
      'Column(modifier = Modifier.fillMaxSize().padding(24.dp)) {',
      'Column(\n        modifier = Modifier\n            .fillMaxSize()\n            .padding(24.dp),\n    ) {',
    )
    const result = spliceFormatted(FILE, changed, reformatted(formatted))
    expect(result).toContain('            .padding(24.dp),\n    ) {')
    expect(result).toContain('Title( "Kept   as typed" ,size=1 )')
    expect(result).toContain('fun Footer( )   = Unit')
  })

  it('lays a one-line block out again with its braces', () => {
    const file = 'fun a() {\n    x?.let { Text(it) }\n    b( 1 )\n}\n'
    const changed = file.replace('Text(it)', 'Text(it, maxLines = 1)')
    const laidOut = 'x?.let {\n        Text(\n            it,\n            maxLines = 1,\n        )\n    }'
    const formatted = changed.replace('x?.let { Text(it, maxLines = 1) }', laidOut).replace('b( 1 )', 'b(1)')
    expect(spliceFormatted(file, changed, formatted)).toBe(file.replace('x?.let { Text(it) }', laidOut))
  })

  it('re-indents the taken code to where it stands, not where the formatter put it', () => {
    const changed = FILE.replace(PAY, LONG)
    const shallow = changed.replace(/^ {8}/gm, '  ').replace(LONG, LONG_FORMATTED.replace(/^ {8}/gm, '  '))
    expect(spliceFormatted(FILE, changed, shallow)).toContain('\n        Text(\n      ')
  })

  it('never touches the text of a multiline string', () => {
    const file = 'fun a() {\n    b(1)\n}\n'
    const changed = file.replace('b(1)', 'b(1, """x\n  y""")')
    const formatted = 'fun a() {\n  b(\n    1,\n    """x\n  y""",\n  )\n}\n'
    expect(spliceFormatted(file, changed, formatted)).toContain('"""x\n  y"""')
  })

  it('keeps CRLF files in CRLF', () => {
    const file = FILE.replace(/\n/g, '\r\n')
    const changed = file.replace(PAY, LONG)
    const formatted = FILE.replace(PAY, LONG_FORMATTED)
    expect(spliceFormatted(file, changed, formatted)).toBe(FILE.replace(PAY, LONG_FORMATTED).replace(/\n/g, '\r\n'))
  })

  it('writes the typed text when the formatter answer changes the code', () => {
    const changed = FILE.replace(PAY, LONG)
    expect(spliceFormatted(FILE, changed, changed.replace('maxLines = 1', 'maxLines = 2'))).toBe(changed)
  })

  it('leaves the file alone when only its layout was changed', () => {
    const changed = FILE.replace(PAY, 'Text(\n    text = "Pay",\n    color = Color.Red,\n)')
    expect(spliceFormatted(FILE, changed, changed)).toBe(FILE)
  })
})

/* Kotlin ends a jump, or a statement, at a line break: these two run differently */
const SKIPPED = 'fun a(x: Int) {\n    log( x )\n    return\n    println("side effect")\n}\n'
const RUN = SKIPPED.replace('return\n    println', 'return println')

describe('line breaks that are code', () => {
  it.each([
    ['joined onto return', SKIPPED, RUN],
    ['split off return', RUN, SKIPPED],
  ])('writes a call %s', (_, file, changed) => {
    expect(sameCode(file, changed)).toBe(false)
    expect(spliceFormatted(file, changed, changed.replace('log( x )', 'log(x)'))).toBe(changed)
  })

  it.each([
    ['return@run\nfoo()', 'return@run foo()'],
    ['val a = b\n-c', 'val a = b -c'],
    ['val a = b\n(c).d()', 'val a = b(c).d()'],
    ['a\nfoo { }', 'a foo { }'],
    ['i++\nfoo()', 'i++ foo()'],
    /* `step` here is a value, not the infix function */
    ['val a = step\nfoo()', 'val a = step foo()'],
    ['fun f() {\n    return // done\n    g()\n}', 'fun f() {\n    return g() // done\n}'],
    ['x.let {\n    return\n    g()\n}', 'x.let {\n    return g()\n}'],
  ])('tells %j from %j', (a, b) => {
    expect(sameCode(a, b)).toBe(false)
  })

  it.each([
    ['f(a, b)', 'f(\n    a,\n    b,\n)'],
    ['x?.let { g(it) }', 'x?.let {\n    g(it)\n}'],
    ['val a = b.c().d()', 'val a =\n    b\n        .c()\n        .d()'],
    ['val a = b && c', 'val a =\n    b &&\n        c'],
    ['@Composable fun F() {}', '@Composable\nfun F() {}'],
    ['@Suppress("x") val a = 1', '@Suppress("x")\nval a = 1'],
    ['fun f() { a(); b() }', 'fun f() {\n    a();\n    b()\n}'],
    ['if (a) {\n} else {\n}', 'if (a) {\n}\nelse\n{\n}'],
    ['val a = when (x) { else -> 1 }', 'val a = when (x) {\n    else ->\n        1\n}'],
    ['return f(a)', 'return f(\n    a\n)'],
    /* the breaks a formatter adds in this repo's own Kotlin */
    ['return null to R("x")', 'return null to\n    R("x")'],
    ['val a = (b shl 8) or (c and 1) or d', 'val a = (b shl 8) or\n    (c and\n        1) or\n    d'],
    ['val c: C @Composable get() = d', 'val c: C\n    @Composable get() = d'],
  ])('takes %j and %j for the same code', (a, b) => {
    expect(sameCode(a, b)).toBe(true)
  })
})

describe('sameCode and mapLines', () => {
  it('ignores layout and trailing commas, not string content', () => {
    expect(sameCode('a(b, c)', 'a(\n  b,\n  c,\n)')).toBe(true)
    expect(sameCode('a("x y")', 'a("x  y")')).toBe(false)
  })

  it('ignores how deep a block comment is indented, not what it says', () => {
    expect(sameCode('/**\n * Doc.\n */\nval a = 1', '  /**\n   * Doc.\n   */\n  val a = 1')).toBe(true)
    expect(sameCode('/* a b */', '/* a  b */')).toBe(false)
  })

  it('finds the selected lines in the formatted text', () => {
    const formatted = FILE.replace(PAY, 'Text(\n            text = "Pay",\n            color = Color.Red,\n        )')
    expect(mapLines(FILE, formatted, 7, 7)).toEqual([7, 10])
    expect(mapLines(FILE, formatted, 8, 8)).toEqual([11, 11])
  })
})
