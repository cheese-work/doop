import type { MountComponent } from './neutralMountBridge'

/** Click-to-jump support for the mount Code tab: a symbol map built from the served files and components[]. */

export interface SymbolDef {
  name: string
  filePath: string
  line: number
}

export interface NavEntry {
  filePath: string
  line: number
}

export type SymbolMap = Map<string, SymbolDef[]>

const DEF_RE =
  /^\s*(?:(?:public|private|internal|protected|inline|suspend|operator|override|open|abstract|data|sealed|enum|annotation|expect|actual|tailrec|infix)\s+)*(?:fun\s+(?:<[^>]*>\s*)?(?:[\w<>?,.\s]+\.)?(\w+)\s*\(|(?:class|object|interface)\s+(\w+))/

/** Every `fun`, `class`, `object` and `interface` definition in one file (1-based lines). */
export function extractDefinitions(filePath: string, content: string): SymbolDef[] {
  const defs: SymbolDef[] = []
  const lines = content.split('\n')
  for (let idx = 0; idx < lines.length; idx++) {
    const m = DEF_RE.exec(lines[idx]!)
    const name = m?.[1] ?? m?.[2]
    if (name) defs.push({ name, filePath, line: idx + 1 })
  }
  return defs
}

/** Parsed definitions first (exact lines), then components[] for files that are not loaded yet. */
export function buildSymbolMap(
  components: readonly MountComponent[],
  cache: Readonly<Record<string, string>>,
): SymbolMap {
  const map: SymbolMap = new Map()
  const add = (def: SymbolDef) => {
    const list = map.get(def.name)
    if (!list) map.set(def.name, [def])
    else if (!list.some((d) => d.filePath === def.filePath && d.line === def.line)) list.push(def)
  }
  const parsedFiles = new Set<string>()
  for (const [filePath, content] of Object.entries(cache)) {
    parsedFiles.add(filePath)
    for (const def of extractDefinitions(filePath, content)) add(def)
  }
  for (const c of components) {
    if (!c.name || !c.sourceFile || c.line === null || c.line < 1) continue
    /* a file we parsed already knows the exact line; the component entry would only duplicate or contradict it */
    if (parsedFiles.has(c.sourceFile) && map.get(c.name)?.some((d) => d.filePath === c.sourceFile)) continue
    add({ name: c.name, filePath: c.sourceFile, line: c.line })
  }
  return map
}

/** Same file wins, then a file we have parsed (listed first), then whatever components[] reported. */
export function resolveDefinition(map: SymbolMap, name: string, fromFile: string): SymbolDef | null {
  const defs = map.get(name)
  if (!defs?.length) return null
  return defs.find((d) => d.filePath === fromFile) ?? defs[0]!
}

/** The identifier that covers `offset` in `content`, or null when the offset sits between words. */
export function identifierAt(content: string, offset: number): string | null {
  const part = (c: string | undefined) => !!c && /[A-Za-z0-9_]/.test(c)
  let start = offset
  let end = offset
  while (start > 0 && part(content[start - 1])) start--
  while (end < content.length && part(content[end])) end++
  if (start === end) return null
  const word = content.slice(start, end)
  return /^[A-Za-z_]/.test(word) ? word : null
}

export function fileBase(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath
}

/** `Screen.kt:42 → Components.kt:18` */
export function formatBreadcrumb(trail: readonly NavEntry[]): string {
  return trail.map((e) => `${fileBase(e.filePath)}:${e.line}`).join(' → ')
}
