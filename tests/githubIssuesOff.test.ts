import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/* RC-258: GitHub Issues is off on cheese-work/doop (`has_issues=false`); work is tracked in Multica. Every issue
   write there answers HTTP 410 "Issues has been disabled in this repository": the freshness watch failed 9 of 9 runs
   on it (21 Dec, 08:50 to 09:51 UTC), and so did `Main red issue` runs 50790021125 and 50793273216. A workflow that
   asks for `issues: write` can only fail here, so none may. */
const dir = '.github/workflows'
const workflows = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))
const code = (f: string) => readFileSync(path.join(dir, f), 'utf8').replace(/^\s*#.*$/gm, '')

describe('GitHub Issues is off on this repository (RC-258)', () => {
  it.each(workflows)('%s asks for no issues: write', (f) => {
    expect(code(f)).not.toMatch(/^\s*issues:\s*write\b/m)
  })
})
