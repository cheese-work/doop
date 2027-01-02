import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/* CHE-7083 (S4 of CHE-7064): every `createFrame` caller declares where its content comes from. The compiler already
   demands an origin argument; this table pins WHICH origin each caller declares, so a caller that starts copying
   content (and so must inherit the source page's authors) cannot keep saying `new` unnoticed. */
const root = path.resolve(import.meta.dirname, '..')

/** the text of each `createFrame(...)` call in a file, balanced to its closing paren */
function calls(file: string): string[] {
  const src = fs.readFileSync(path.join(root, file), 'utf8')
  const out: string[] = []
  for (const match of src.matchAll(/(?<!function |deps\.)\bcreateFrame\(/g)) {
    const start = match.index! + match[0].length
    let depth = 1
    let i = start
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '(') depth++
      else if (src[i] === ')') depth--
    }
    out.push(src.slice(start, i - 1))
  }
  return out
}

/** the origin a call passes: the literal `new`, the `origin` a route computed, or a `copy` literal */
function originOf(call: string): string {
  const tail = call
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/,\s*([}\]])/g, ' $1')
    .replace(/,$/, '')
    /* the signed-in user id a REST route passes after the origin */
    .replace(/, req\.user!\.id$/, '')
    /* the canvas write entry hands on the command's origin, then its user id */
    .replace(/, command\.origin, command\.userId$/, ', origin')
  if (tail.endsWith("{ kind: 'new' }")) return 'new'
  if (/\{ kind: 'copy'/.test(tail)) return 'copy'
  if (/\borigin$/.test(tail)) return 'origin'
  return `unknown: ${tail.slice(-60)}`
}

/** the origin each `create-frame` command of the canvas write entry (upstream v0.16.0) declares: frames are now
 *  made through `runCanvasWrite` / `runImportWrite` / `landImportFrame`, whose command carries `origin`, not
 *  through a direct `createFrame` call */
function commandOrigins(file: string): string[] {
  const src = fs.readFileSync(path.join(root, file), 'utf8')
  const out: string[] = []
  for (const match of src.matchAll(/type: 'create-frame',/g)) {
    let i = match.index!
    for (let depth = 0; i >= 0; i--) {
      if (src[i] === '}') depth++
      else if (src[i] === '{' && depth-- === 0) break
    }
    let j = i
    for (let depth = 0; j < src.length; j++) {
      if (src[j] === '{') depth++
      else if (src[j] === '}' && --depth === 0) break
    }
    const command = src.slice(i, j + 1).replace(/\s+/g, ' ')
    if (/origin: \{ kind: 'new' \}/.test(command)) out.push('new')
    else if (/origin: \{ kind: 'copy'/.test(command)) out.push('copy')
    else if (/[{,] origin[,}]/.test(command) || /origin: origin\b/.test(command)) out.push('origin')
    else out.push(`missing: ${command.slice(0, 60)}`)
  }
  return out
}

/** file -> the origin of each of its callers, direct `createFrame` calls first, then `create-frame` commands, each
 *  in source order. A caller that copies content declares `copy` (or, for the REST route that takes it from the
 *  client, a computed `origin`). */
const CALLERS: Record<string, string[]> = {
  'server/actions.ts': ['origin'], // the passthrough to the store hands on the origin its own caller declared
  'server/agentApi.ts': ['new'], // the agent REST create
  'server/canvasWrites.ts': ['origin'], // the entry hands on the origin its command declared
  // webpageImport's `deps.createFrame` is the injected maker; its command declares the origin
  'server/componentActions.ts': ['new'], // a component's main frame is new content
  'server/demo.ts': ['new'],
  'server/figmaImport.ts': ['new'], // imported from Figma, with no source Doop page
  'server/githubRecon.ts': ['new'],
  'server/index.ts': ['origin', 'new'], // REST create (new, or copy when the client names copiedFrom); website import
  'server/ingest.ts': ['new'],
  'server/mcp.ts': ['new', 'new'], // upsert_mount_frame (direct), create_frame (command)
  'server/meta.ts': ['new'],
  'server/resident.ts': ['new'],
  'server/seed.ts': ['new', 'new'],
  'server/webpageImport.ts': ['new'],
}

const originsOf = (file: string) => [...calls(file).map(originOf), ...commandOrigins(file)]

describe('createFrame callers declare their origin', () => {
  it.each(Object.entries(CALLERS))('%s', (file, expected) => {
    expect(originsOf(file)).toEqual(expected)
  })

  it('no other server file calls createFrame', () => {
    const listed = new Set(Object.keys(CALLERS))
    const found = fs
      .readdirSync(path.join(root, 'server'), { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts'))
      .map((f) => `server/${f}`)
      .filter((f) => !listed.has(f) && f !== 'server/store.ts' && originsOf(f).length > 0)
    expect(found).toEqual([])
  })
})
