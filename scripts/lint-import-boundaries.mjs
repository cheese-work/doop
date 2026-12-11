import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/* The layer boundaries between shared/, src/ and server/, as an oxlint JS plugin (`jsPlugins` in
   .oxlintrc.json; .context/CODESTYLE.md#layer-boundaries). Each import is resolved to the file it
   names, both ends are put in a layer, and an edge FORBIDDEN lists is reported with what to do
   instead. It resolves paths, so `../../server/env.ts` and `@/…` are caught at any depth, which
   oxlint's own no-restricted-imports, matching only the import string, cannot do.

   It checks `import` and `export … from` (type-only when written `import type` / `export type`:
   `import { type X }` stays a runtime import under verbatimModuleSyntax), `import()`, the type
   `import('…').T` and `require()`, through relative paths and the `@/` alias. Packages are not
   its concern, nor `import.meta.glob`; `import x = require()` cannot occur (erasableSyntaxOnly).
   tests/importBoundariesLint.test.ts runs it through oxlint. */

/** The real path, so a checkout opened through a symlink or junction is still inside ROOT. */
function real(file) {
  try {
    return realpathSync.native(file)
  } catch {
    return file
  }
}

const ROOT = real(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'))

const LAYERS = ['shared', 'src', 'server']
const NAMES = {
  shared: 'shared/',
  src: 'src/ (the browser app)',
  server: 'server/',
}

/** The layer of a repo-relative path, or undefined outside the three. */
function layerOf(file) {
  const [top] = file.split('/')
  return file.includes('/') && LAYERS.includes(top) ? top : undefined
}

const FROM_SHARED =
  'shared/ runs in the browser and on the server, so it imports only shared/ and packages. Move the piece you need into shared/, or have the caller pass it in.'
const BROWSER_TO_SERVER =
  'The browser app reaches the server over HTTP and the canvas room socket, never by import. Move what both sides need into shared/.'

/* importer layer -> imported layer -> what to do instead. An edge not listed is allowed: each
   layer imports itself and shared/. `types: true` would let `import type` through and stop
   everything else. */
const FORBIDDEN = {
  shared: { src: FROM_SHARED, server: FROM_SHARED },
  src: { server: BROWSER_TO_SERVER },
  server: { src: 'server/ does not import the browser app. Move what both sides need into shared/.' },
}

/** The repo-relative path an import names, or undefined for a package or a path out of the repo. */
function resolveImport(filename, specifier) {
  const bare = specifier.replace(/[?#].*$/, '')
  let absolute
  if (bare.startsWith('.')) absolute = path.resolve(path.dirname(filename), bare)
  else if (bare.startsWith('@/')) absolute = path.join(ROOT, 'src', bare.slice(2))
  else return undefined
  const relative = path.relative(ROOT, absolute).split(path.sep).join('/')
  return relative.startsWith('..') ? undefined : relative
}

const layers = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep the shared/, src/ and server/ layers apart.' },
    schema: [],
  },
  create(context) {
    const filename = real(context.filename)
    const from = layerOf(path.relative(ROOT, filename).split(path.sep).join('/'))
    const forbidden = from && FORBIDDEN[from]
    if (!forbidden) return {}

    function check(source, typeOnly) {
      if (source?.type !== 'Literal' || typeof source.value !== 'string') return
      const target = resolveImport(filename, source.value)
      const to = target && layerOf(target)
      const edge = to && forbidden[to]
      if (!edge) return
      const { types = false, message } = typeof edge === 'string' ? { message: edge } : edge
      if (types && typeOnly) return
      context.report({
        node: source,
        message: `'${source.value}' crosses from ${NAMES[from]} into ${NAMES[to]}. ${message}`,
      })
    }

    return {
      ImportDeclaration: (node) => check(node.source, node.importKind === 'type'),
      ExportNamedDeclaration: (node) => check(node.source, node.exportKind === 'type'),
      ExportAllDeclaration: (node) => check(node.source, node.exportKind === 'type'),
      ImportExpression: (node) => check(node.source, false),
      /* `import('../x').T` in a type position: its string sits in a literal type */
      TSImportType: (node) => check(node.source ?? node.argument?.literal, true),
      'CallExpression[callee.name="require"]': (node) => check(node.arguments[0], false),
    }
  },
}

export default { meta: { name: 'boundaries' }, rules: { layers } }
