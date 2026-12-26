// RC-702: CLAUDE.md and the files it @-imports load into every agent session, so their total has a
// budget. Usage: node scripts/ci/context-budget.mjs [repo root]
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'

const LIMIT = 60_000
const root = resolve(process.argv[2] ?? resolve(import.meta.dirname, '../..'))

// An @ inside a fenced block or a code span imports nothing. One inside link text does.
const imports = (text) =>
  [
    ...text
      .replace(/^(```|~~~)[\s\S]*?^\1/gm, '')
      .replace(/`[^`\n]*`/g, '')
      .matchAll(/(?<![\w.])@([\w./-]+)/g),
  ].map((match) => match[1].replace(/\.+$/, ''))

const sizes = new Map()
const queue = [resolve(root, 'CLAUDE.md')]
while (queue.length > 0) {
  const file = queue.pop()
  if (sizes.has(file) || !existsSync(file) || !statSync(file).isFile()) continue
  const content = readFileSync(file)
  sizes.set(file, content.length)
  queue.push(...imports(content.toString('utf8')).map((path) => resolve(dirname(file), path)))
}

const total = [...sizes.values()].reduce((sum, size) => sum + size, 0)
const summary = `CLAUDE.md and its @ imports: ${total} bytes of ${LIMIT}`
if (total > LIMIT) {
  const [file, size] = [...sizes].sort((a, b) => b[1] - a[1])[0]
  console.error(`${summary}. Largest: ${relative(root, file)} (${size} bytes). Link it without the @.`)
  process.exit(1)
}
console.log(summary)
