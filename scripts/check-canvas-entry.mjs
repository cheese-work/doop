// Run after vite build. Check what the browser fetches before the route is known,
// including shared chunks that Vite preloads even on a guest canvas.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliCompressSync, constants } from 'node:zlib'

const dir = process.argv[2] ?? 'dist'
const html = readFileSync(join(dir, 'index.html'), 'utf8')
const scripts = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((match) => match[1])
const pages = new Set()
let bytes = 0
for (const script of scripts) {
  const file = join(dir, script)
  bytes += brotliCompressSync(readFileSync(file), { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }).length
  if (/^assets\/(?:rolldown-runtime|preload-helper)-/.test(script)) continue
  const { sources } = JSON.parse(readFileSync(file + '.map', 'utf8'))
  for (const source of sources) {
    const page = source.match(/\/src\/pages\/(\w+)\.tsx$/)
    if (page) pages.add(page[1])
  }
}
console.log('Initial JS (Brotli 4)', bytes, 'bytes', [...pages])
assert(pages.has('CanvasPage'), 'The canvas should start without another module request')
for (const page of ['Admin', 'Home', 'AutomationEditor', 'Workspace', 'Settings', 'Changelog']) {
  assert(!pages.has(page), page + ' leaked into the canvas entry')
}
