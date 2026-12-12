#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = resolve(__dirname, '../..')

// Split literal so this script itself never triggers the denylist or git grep.
const FORBIDDEN_RE = new RegExp('coo' + 'per', 'i')
const ALLOWED_PATHS = new Set(['LICENSE', 'cursor-plugin/LICENSE', 'vscode-extension/LICENSE'])

export function isAllowedDenylistPath(relPath) {
  return ALLOWED_PATHS.has(relPath.replace(/\\/g, '/'))
}

export function scanFilesForDenylist(root, relPaths) {
  const hits = []
  for (const rawRel of relPaths) {
    const relPath = rawRel.replace(/\\/g, '/')
    if (isAllowedDenylistPath(relPath)) continue
    if (FORBIDDEN_RE.test(relPath)) {
      hits.push({ path: relPath, line: 0, reason: 'filename' })
    }
    const absPath = join(root, relPath)
    if (!existsSync(absPath)) continue
    if (!statSync(absPath).isFile()) continue
    const buf = readFileSync(absPath)
    // Scan raw single-byte ASCII/UTF-8 bytes even when NUL bytes are present so
    // binary-prefixed payloads cannot evade the content check.
    const lines = buf.toString('latin1').split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      if (FORBIDDEN_RE.test(lines[i])) {
        hits.push({ path: relPath, line: i + 1, reason: 'content' })
      }
    }
  }
  return hits
}

export function listRepoFiles(root) {
  const out = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    maxBuffer: 64 * 1024 * 1024,
  })
  return out.toString('utf8').split('\0').filter(Boolean)
}

export function main(argv = process.argv.slice(2)) {
  const rootIdx = argv.indexOf('--root')
  const root = rootIdx !== -1 && argv[rootIdx + 1] ? resolve(argv[rootIdx + 1]) : DEFAULT_ROOT
  const files = listRepoFiles(root)
  const hits = scanFilesForDenylist(root, files)
  if (hits.length > 0) {
    for (const hit of hits) {
      const loc = hit.line > 0 ? `${hit.path}:${hit.line}` : hit.path
      console.error(`neutral-denylist: forbidden ${hit.reason} match at ${loc}`)
    }
    return 1
  }
  console.log(`neutral-denylist: OK (${files.length} files checked)`)
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main()
}
