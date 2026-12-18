#!/usr/bin/env node
// Deterministic Pstack PR hygiene guard (RC-44). Zero external dependencies; Node 18+.
// Usage: node scripts/ci/pr-hygiene.mjs [--pr <json>] [--stats <json> | --base <ref>] [--protected-roots RC-14]
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const ISSUE_KEY_RE = /\b([A-Z][A-Z0-9]+-\d+)\b/g
const PART_OF_RE = /\bpart\s+of\s*:?\s*([A-Z][A-Z0-9]+-\d+)\b/gi
const CLOSES_RE = /\b(closes?|closed|fix(?:es|ed)?|resolves?|resolved)\s*:?\s*([A-Z][A-Z0-9]+-\d+)\b/gi
const STACK_MULTI_RE = /\bstack\s*:\s*layer\s+\d+\s*\/\s*([2-9]\d*|\d{2,})\b/i
const LOCKFILE_RE = /(^|\/)(bun\.lockb?|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|gradle\.lockfile)$/
const TEST_PATH_RE =
  /(^|\/)(tests?|__tests__)\/|(^|\/)src\/(test|androidTest|androidHostTest|commonTest|jvmTest|wasmJsTest)\/|\.(test|spec)\.[a-z0-9]+$|Test\.(kt|java)$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$/
const CODE_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs|kt|kts|java|py|go|rs|sh)$/
const NON_PROD_RE = /^(\.claude\/|\.github\/|docs\/)|(^|\/)(settings|build)\.gradle\.kts$/
const VALUE_FLAGS = {
  '--pr': 'prFile',
  '--title': 'title',
  '--body': 'body',
  '--body-file': 'bodyFile',
  '--stats': 'statsFile',
  '--base': 'base',
  '--head': 'head',
}

function liveLines(body) {
  const text = String(body ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
  let fence = null
  return text.split('\n').filter((line) => {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null
      return false
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (open) {
      fence = open[1]
      return false
    }
    return true
  })
}

export const isLockfile = (p) => LOCKFILE_RE.test(String(p).replace(/\\/g, '/'))
export const isTestFile = (p) => TEST_PATH_RE.test(String(p).replace(/\\/g, '/'))
export function isCodeFile(p) {
  const norm = String(p).replace(/\\/g, '/')
  return !isTestFile(norm) && !isLockfile(norm) && !NON_PROD_RE.test(norm) && CODE_EXT_RE.test(norm)
}

export function parseIssueRefs(body, title = '') {
  const clean = [String(title ?? ''), ...liveLines(body)].join('\n')
  const partOf = [...new Set([...clean.matchAll(PART_OF_RE)].map((m) => m[1].toUpperCase()))]
  const closes = [...clean.matchAll(CLOSES_RE)].map((m) => ({ verb: m[1], key: m[2].toUpperCase() }))
  return { partOf, closes }
}

export function parseStatsJson(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return []
  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    const out = []
    let [depth, inStr, esc, start, lastEnd, chunks] = [0, false, false, -1, 0, 0]
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (inStr) {
        if (esc) esc = false
        else if (ch === '\\') esc = true
        else if (ch === '"') inStr = false
      } else if (ch === '"') inStr = true
      else if (ch === '[' || ch === '{') {
        if (depth === 0) {
          if (text.slice(lastEnd, i).trim()) throw new Error('Invalid stats JSON')
          start = i
        }
        depth++
      } else if (ch === ']' || ch === '}') {
        if (--depth < 0) throw new Error('Invalid stats JSON')
        if (depth === 0 && start !== -1) {
          const item = JSON.parse(text.slice(start, i + 1))
          out.push(...(Array.isArray(item) ? item : [item]))
          lastEnd = i + 1
          start = -1
          chunks++
        }
      }
    }
    if (depth !== 0 || chunks === 0 || text.slice(lastEnd).trim()) throw new Error('Invalid stats JSON')
    return out
  }
}

export function parseNumstat(raw) {
  const stats = []
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue
    const [add, del, ...rest] = line.split('\t')
    const filePath = rest.join('\t')
    if (!filePath) continue
    stats.push({
      path: filePath,
      additions: add === '-' ? 0 : Number.parseInt(add, 10) || 0,
      deletions: del === '-' ? 0 : Number.parseInt(del, 10) || 0,
    })
  }
  return stats
}

export function gitDiffStats(base, head = 'HEAD', cwd = process.cwd()) {
  const args = ['diff', '--numstat', '--no-renames', `${base}...${head}`]
  return parseNumstat(execFileSync('git', args, { cwd, encoding: 'utf8' }))
}

export function evaluatePrHygiene({
  title = '',
  body = '',
  stats = [],
  protectedRoots = [],
  maxLoc = 400,
  strictSize = false,
  multiPr = false,
} = {}) {
  const errors = []
  const warnings = []
  const pushErr = (code, message) => errors.push({ code, message })
  const protectedSet = new Set(protectedRoots.map((k) => String(k).trim().toUpperCase()).filter(Boolean))
  const refs = parseIssueRefs(body, title)
  const cleanBody = liveLines(body).join('\n')
  const isStacked = multiPr || STACK_MULTI_RE.test(cleanBody) || STACK_MULTI_RE.test(title)

  if ([...String(title).matchAll(ISSUE_KEY_RE), ...cleanBody.matchAll(ISSUE_KEY_RE)].length === 0) {
    warnings.push({ code: 'missing-issue-link', message: 'PR title/body has no issue key (e.g. RC-44).' })
  }
  for (const { verb, key } of refs.closes) {
    if (protectedSet.has(key)) {
      pushErr('closes-protected-root', `Do not use "${verb} ${key}" on protected root ${key}; use "Part of ${key}".`)
    }
    if (refs.partOf.includes(key)) {
      pushErr('closes-and-part-of-conflict', `Conflicting refs for ${key}: both "Part of" and "${verb}" appear.`)
    }
    if (isStacked) {
      pushErr('closes-multi-pr-slice', `Stacked/multi-PR slice uses "${verb} ${key}"; use "Part of ${key}".`)
    }
  }

  const norm = stats.map((s) => ({
    path: String(s.path ?? s.filename ?? '').replace(/\\/g, '/'),
    additions: Number(s.additions) || 0,
    deletions: Number(s.deletions) || 0,
  }))
  const logicalLoc = norm.filter((s) => !isLockfile(s.path)).reduce((sum, s) => sum + s.additions + s.deletions, 0)
  if (logicalLoc > maxLoc) {
    const entry = { code: 'diff-size', message: `Logical diff is ${logicalLoc} LOC (exceeds <=${maxLoc} LOC target).` }
    if (strictSize) errors.push(entry)
    else warnings.push(entry)
  }

  const codeFiles = norm.filter((s) => isCodeFile(s.path)).map((s) => s.path)
  const testFiles = norm.filter((s) => isTestFile(s.path)).map((s) => s.path)
  if (codeFiles.length > 0 && testFiles.length === 0) {
    pushErr('missing-tests', `Production code changed (${codeFiles.slice(0, 3).join(', ')}) without any test file.`)
  }
  return { ok: errors.length === 0, logicalLoc, maxLoc, codeFiles, testFiles, refs, errors, warnings }
}

export function formatReport(res) {
  const meta = `loc=${res.logicalLoc}/${res.maxLoc}, code=${res.codeFiles.length}, tests=${res.testFiles.length}`
  return [
    `pr-hygiene: ${res.ok ? 'PASS' : 'FAIL'} (${meta})`,
    ...res.errors.map((e) => `  ERROR [${e.code}] ${e.message}`),
    ...res.warnings.map((w) => `  WARN  [${w.code}] ${w.message}`),
  ].join('\n')
}

const splitCsv = (v) =>
  String(v)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

function parseArgs(argv) {
  const opts = { head: 'HEAD', maxLoc: 400, strictSize: false, multiPr: false, json: false, protectedRoots: [] }
  const envRoots = process.env.PR_HYGIENE_PROTECTED_ROOTS
  if (envRoots) opts.protectedRoots.push(...splitCsv(envRoots))
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`)
      return argv[++i]
    }
    if (arg in VALUE_FLAGS) opts[VALUE_FLAGS[arg]] = next()
    else if (arg === '--protected-roots') opts.protectedRoots.push(...splitCsv(next()))
    else if (arg === '--max-loc') {
      const n = Number.parseInt(next(), 10)
      if (!Number.isFinite(n) || n < 1) throw new Error('--max-loc must be a positive integer')
      opts.maxLoc = n
    } else if (arg === '--strict-size') opts.strictSize = true
    else if (arg === '--multi-pr') opts.multiPr = true
    else if (arg === '--json') opts.json = true
    else throw new Error(`Unknown flag: ${arg}`)
  }
  return opts
}

export function main(argv = process.argv.slice(2)) {
  let opts
  try {
    opts = parseArgs(argv)
  } catch (err) {
    console.error(`pr-hygiene: ${err instanceof Error ? err.message : String(err)}`)
    return 2
  }
  const pr = opts.prFile ? JSON.parse(readFileSync(opts.prFile, 'utf8')) : {}
  const title = opts.title ?? pr.title ?? ''
  let body = pr.body ?? ''
  if (opts.bodyFile) body = readFileSync(opts.bodyFile, 'utf8')
  if (opts.body !== undefined) body = opts.body
  const stats = opts.statsFile
    ? parseStatsJson(readFileSync(opts.statsFile, 'utf8'))
    : opts.base
      ? gitDiffStats(opts.base, opts.head)
      : []
  const res = evaluatePrHygiene({ title, body, stats, ...opts })
  const report = formatReport(res)
  console.log(opts.json ? JSON.stringify(res, null, 2) : report)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`)
  return res.ok ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main()
}
