import { z } from 'zod'
import type { LintFinding, RowStatus } from './frameLintResult.ts'

const RULES = ['inset-seam'] as const
const CASES = { cut40: { width: 401, height: 800, insetTop: 40 } } as const
const caseSize = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  insetTop: z.number().int().nonnegative(),
})
const key = z.object({ rule: z.string(), screen: z.string(), case: z.string() })
const coordinate = z.number().finite().nonnegative()
const extent = z.number().finite().positive()
const finding = z.object({
  rect: z.object({ x: coordinate, y: coordinate, w: extent, h: extent }),
  share: z.number().min(0).max(1),
})
const row = z.discriminatedUnion('outcome', [
  key.extend({
    outcome: z.literal('evaluated'),
    picture: z.string().regex(/^[a-f0-9]{64}$/i),
    finding: finding.optional(),
  }),
  key.extend({
    outcome: z.enum(['inapplicable', 'unevaluated', 'failed']),
    reason: z.string().trim().min(1),
    finding: z.never().optional(),
  }),
])
const identity = z.object({ buildId: z.string().min(1), sha: z.string().min(1) })
const entries = z.custom<unknown[]>(Array.isArray)
const meta = identity.extend({ screens: entries })
const lint = identity.extend({
  schema: z.literal('mount-lint/v1'),
  ruleset: z.string(),
  cases: z.custom<Record<string, unknown>>(
    (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
  ),
  manifest: entries,
  rows: entries,
})

type MountLintResult = { status: RowStatus; reason?: string; findings: LintFinding[] }

function notChecked(reason: string): MountLintResult {
  return { status: 'NOT-RUN', reason: `not checked: ${reason}`, findings: [] }
}

function checkKey(entry: z.infer<typeof key>): string {
  return JSON.stringify([entry.rule, entry.case])
}

function matchesExpected(entries: z.infer<typeof key>[], expected: Set<string>): boolean {
  const actual = new Set(entries.map(checkKey))
  return (
    entries.length === expected.size && actual.size === expected.size && [...actual].every((id) => expected.has(id))
  )
}

/** Stop at the first invalid entry and keep only this screen's checks. */
function screenEntries<T extends { screen: string }>(raw: unknown[], schema: z.ZodType<T>, screen: string): T[] | null {
  const selected: T[] = []
  for (const value of raw) {
    const entry = schema.safeParse(value)
    if (!entry.success) return null
    if (entry.data.screen === screen) selected.push(entry.data)
  }
  return selected
}

/** Evaluate only the selected screen, against checks defined by Doop for this ruleset. */
export function evaluateMountLint(rawMeta: unknown, screen: string, rawLint: unknown): MountLintResult {
  const build = meta.safeParse(rawMeta)
  if (!build.success) return notChecked('invalid build metadata')
  if (!build.data.screens.some((name) => typeof name === 'string' && name.trim() === screen)) {
    return notChecked('screen absent from build metadata')
  }

  const parsed = lint.safeParse(rawLint)
  if (!parsed.success) return notChecked('invalid lint.json')
  const data = parsed.data
  if (data.buildId !== build.data.buildId || data.sha !== build.data.sha) return notChecked('stale lint.json')
  if (data.ruleset !== 'ml-1') return notChecked('unknown ruleset')

  const cases = Object.entries(CASES)
  if (
    Object.keys(data.cases).length !== cases.length ||
    cases.some(([id, expected]) => {
      const actual = caseSize.safeParse(data.cases[id]).data
      return (
        actual?.width !== expected.width || actual.height !== expected.height || actual.insetTop !== expected.insetTop
      )
    })
  )
    return notChecked('case settings do not match ruleset')

  const expected = new Set(RULES.flatMap((rule) => cases.map(([id]) => checkKey({ rule, case: id, screen }))))
  const manifest = screenEntries(data.manifest, key, screen)
  if (!manifest || !matchesExpected(manifest, expected)) return notChecked('manifest does not match expected checks')
  const rows = screenEntries(data.rows, row, screen)
  if (!rows || !matchesExpected(rows, expected)) return notChecked('rows do not match expected checks')

  const findings: LintFinding[] = []
  let evaluated = 0
  let incomplete = false
  for (const entry of rows) {
    if (entry.outcome !== 'evaluated') {
      incomplete ||= entry.outcome !== 'inapplicable'
      continue
    }
    evaluated++
    if (!entry.finding) continue
    const settings = CASES[entry.case as keyof typeof CASES]
    const { width, height, insetTop } = settings
    const {
      rect: { x, y, w, h },
      share,
    } = entry.finding
    if (x + w > width || y + h > height) return notChecked('finding outside case viewport')
    findings.push({
      rule: entry.rule,
      level: 'warn',
      viewport: { width, height },
      message: `${entry.rule} (${entry.case}, inset ${insetTop} dp): ${Math.round(100 * share)}% change across strip at (${x}, ${y}), ${w} × ${h} dp.`,
    })
  }
  if (!evaluated) return notChecked('no checks evaluated')
  if (incomplete) return { status: 'partial', reason: 'not checked: some checks did not evaluate', findings }
  return { status: 'ok', findings }
}
