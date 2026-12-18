#!/usr/bin/env node
// Production LOC budget gate (RC-71): counts prod additions + deletions from merge base, <= 300.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const MAX_BUFFER = 64 * 1024 * 1024
const PROD_ROOT_RE = /^(src|server|shared|workers)\//
const TEST_RE =
  /^(tests\/|scripts\/.+\.(test|spec)\.(mjs|cjs|js|ts)$|android\/app\/src\/(test|androidTest)\/|ios\/(Tests|ConnectionTests|BlitzKit\/rust\/tests)\/|desktop\/src-tauri(-chromium)?\/tests\/)/
const LOCK_RE =
  /^(bun\.lockb?|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|desktop\/bun\.lockb?|desktop\/src-tauri(-chromium)?\/Cargo\.lock|ios\/BlitzKit\/rust\/Cargo\.lock|android\/gradle\.lockfile)$/
const GEN_RE =
  /^(dist|storybook-static|public\/claude-extension)\/|^desktop\/src-tauri(-chromium)?\/(gen|target)\/|^ios\/(DerivedData[^/]*|\.build|BlitzKit\/lib|BlitzKit\/rust\/target)\/|^android\/(\.gradle|\.kotlin|build|app\/build)\//

export function validatePath(raw) {
  if (typeof raw !== 'string' || !raw || raw.includes('\0')) throw new Error(`Invalid path: ${JSON.stringify(raw)}`)
  const norm = raw.replace(/\\/g, '/')
  if (norm.startsWith('/') || norm.endsWith('/')) throw new Error(`Invalid path: ${raw}`)
  const parts = norm.split('/')
  if (parts.some((seg) => !seg || seg === '.' || seg === '..')) throw new Error(`Invalid path traversal: ${raw}`)
  return norm
}

export function isExcludedPath(raw) {
  const norm = validatePath(raw)
  if (PROD_ROOT_RE.test(norm)) return false
  return TEST_RE.test(norm) || LOCK_RE.test(norm) || GEN_RE.test(norm)
}

function parseCount(token) {
  if (token === '-') return 0
  if (!/^\d+$/.test(token)) throw new Error(`Invalid numstat count: ${token}`)
  return Number.parseInt(token, 10)
}

export function parseNumstatZ(raw) {
  if (typeof raw !== 'string') throw new Error('Invalid numstat input')
  const parts = raw.split('\0')
  const entries = []
  let i = 0
  while (i < parts.length) {
    if (i === parts.length - 1 && parts[i] === '') break
    const head = parts[i++]
    const match = /^([^\t]+)\t([^\t]+)\t(.*)$/.exec(head)
    if (!match) throw new Error(`Invalid numstat record: ${JSON.stringify(head)}`)
    const additions = parseCount(match[1])
    const deletions = parseCount(match[2])
    if (match[3] === '') {
      const oldRaw = parts[i++]
      const newRaw = parts[i++]
      if (!oldRaw || !newRaw) throw new Error('Truncated rename record in numstat output')
      entries.push({
        oldPath: validatePath(oldRaw),
        path: validatePath(newRaw),
        additions,
        deletions,
        renamed: true,
      })
    } else {
      entries.push({ oldPath: null, path: validatePath(match[3]), additions, deletions, renamed: false })
    }
  }
  return entries
}

function validateRef(ref, label) {
  if (typeof ref !== 'string' || !ref || ref.startsWith('-') || /[\s\0]/.test(ref)) {
    throw new Error(`Invalid git ref for ${label}: ${JSON.stringify(ref)}`)
  }
}

export function gitDiffEntries(base, head = 'HEAD', cwd = process.cwd()) {
  validateRef(base, '--base')
  validateRef(head, '--head')
  const git = (args) =>
    execFileSync('git', ['-c', 'core.quotepath=off', ...args], { cwd, encoding: 'utf8', maxBuffer: MAX_BUFFER })
  const mergeBase = git(['merge-base', '--', base, head]).trim()
  if (!/^[0-9a-f]{40}$/.test(mergeBase)) throw new Error(`Unable to resolve merge-base for ${base}..${head}`)
  const entries = parseNumstatZ(git(['-c', 'diff.renameLimit=0', 'diff', '--numstat', '-z', '-M', mergeBase, head]))
  const resolved = []
  for (const e of entries) {
    if (e.renamed && isExcludedPath(e.oldPath) !== isExcludedPath(e.path)) {
      const unfolded = git(['diff', '--numstat', '-z', '--no-renames', mergeBase, head, '--', e.oldPath, e.path])
      resolved.push(...parseNumstatZ(unfolded))
    } else {
      resolved.push(e)
    }
  }
  return { mergeBase, entries: resolved }
}

export function evaluateLocBudget(entries, { maxLoc = 300 } = {}) {
  if (!Number.isInteger(maxLoc) || maxLoc < 1) throw new Error('--max-loc must be a positive integer')
  let prodLoc = 0
  const prodFiles = []
  const excludedFiles = []
  for (const e of entries) {
    const excluded = e.renamed ? isExcludedPath(e.oldPath) && isExcludedPath(e.path) : isExcludedPath(e.path)
    if (excluded) {
      excludedFiles.push(e.path)
    } else {
      const loc = e.additions + e.deletions
      prodLoc += loc
      prodFiles.push({ path: e.path, additions: e.additions, deletions: e.deletions, loc })
    }
  }
  return { ok: prodLoc <= maxLoc, prodLoc, maxLoc, prodFiles, excludedFiles }
}

function parseArgs(argv) {
  const opts = { head: 'HEAD', maxLoc: 300, json: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`)
      return argv[++i]
    }
    if (arg === '--base') opts.base = next()
    else if (arg === '--head') opts.head = next()
    else if (arg === '--numstat-z-file') opts.numstatFile = next()
    else if (arg === '--max-loc') {
      const raw = next()
      if (!/^[1-9]\d*$/.test(raw)) throw new Error('--max-loc must be a positive integer')
      opts.maxLoc = Number.parseInt(raw, 10)
    } else if (arg === '--json') opts.json = true
    else throw new Error(`Unknown flag: ${arg}`)
  }
  if (!opts.numstatFile && !opts.base) throw new Error('Must pass --base <ref> or --numstat-z-file <path>')
  return opts
}

export function main(argv = process.argv.slice(2)) {
  try {
    const opts = parseArgs(argv)
    const entries = opts.numstatFile
      ? parseNumstatZ(readFileSync(opts.numstatFile, 'utf8'))
      : gitDiffEntries(opts.base, opts.head).entries
    const res = evaluateLocBudget(entries, { maxLoc: opts.maxLoc })
    const summary = `loc-budget: ${res.ok ? 'PASS' : 'FAIL'} (${res.prodLoc}/${res.maxLoc} prod LOC)`
    console.log(opts.json ? JSON.stringify(res) : summary)
    return res.ok ? 0 : 1
  } catch (err) {
    console.error(`loc-budget: FAIL (${err instanceof Error ? err.message : String(err)})`)
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main()
}
