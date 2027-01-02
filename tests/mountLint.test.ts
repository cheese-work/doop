import { describe, expect, it } from 'vitest'
import { evaluateMountLint } from '../shared/mountLint.ts'

const build = { buildId: 'b1', sha: 'abc', screens: ['Sample', 'Other'] }
const key = { rule: 'inset-seam', screen: 'Sample', case: 'cut40' }
const evaluated = { ...key, outcome: 'evaluated', picture: 'a'.repeat(64) }
const finding = { level: 'error', rect: { x: 0, y: 40, w: 401, h: 1 }, share: 0.97 }
const published = {
  schema: 'mount-lint/v1',
  ruleset: 'ml-1',
  buildId: build.buildId,
  sha: build.sha,
  cases: { cut40: { width: 401, height: 800, insetTop: 40 } },
  manifest: [key],
  rows: [evaluated],
}

describe('published mount lint', () => {
  it('reports a clean evaluated row and ignores checks for other screens', () => {
    const other = { ...evaluated, screen: 'Other' }
    expect(
      evaluateMountLint(build, 'Sample', {
        ...published,
        manifest: [key, { ...key, screen: 'Other' }],
        rows: [evaluated, other],
      }),
    ).toEqual({ status: 'ok', findings: [] })
  })

  it('reports numbers and labels as a warning even if the upstream says error', () => {
    expect(evaluateMountLint(build, 'Sample', { ...published, rows: [{ ...evaluated, finding }] })).toEqual({
      status: 'ok',
      findings: [
        {
          level: 'warn',
          rule: 'inset-seam',
          viewport: { width: 401, height: 800 },
          message: 'inset-seam (cut40, inset 40 dp): 97% change across strip at (0, 40), 401 × 1 dp.',
        },
      ],
    })
  })

  it.each(['inapplicable', 'unevaluated', 'failed'])('does not count %s as evaluated', (outcome) => {
    expect(
      evaluateMountLint(build, 'Sample', { ...published, rows: [{ ...key, outcome, reason: 'private detail' }] }),
    ).toEqual({ status: 'NOT-RUN', reason: 'not checked: no checks evaluated', findings: [] })
  })

  it.each([
    ['stale build ID', { buildId: 'b2' }],
    ['stale SHA', { sha: 'def' }],
    ['missing row', { rows: [] }],
    ['extra row', { rows: [evaluated, { ...evaluated, case: 'cut41' }] }],
    ['duplicate row', { rows: [evaluated, evaluated] }],
    ['extra manifest key', { manifest: [key, { ...key, case: 'cut41' }] }],
    ['missing manifest key', { manifest: [] }],
    ['missing from both', { manifest: [], rows: [] }],
    ['wrong case size', { cases: { cut40: { width: 400, height: 800, insetTop: 40 } } }],
    ['unknown ruleset', { ruleset: 'ml-2' }],
    ['missing reason', { rows: [{ ...key, outcome: 'failed' }] }],
    ['invalid picture hash', { rows: [{ ...evaluated, picture: 'x' }] }],
    ['invalid finding share', { rows: [{ ...evaluated, finding: { ...finding, share: 1.1 } }] }],
  ])('rejects %s', (_, patch) => {
    expect(evaluateMountLint(build, 'Sample', { ...published, ...patch })).toEqual({
      status: 'NOT-RUN',
      reason: expect.stringMatching(/^not checked: /),
      findings: [],
    })
  })

  it('requires the selected screen to belong to the upstream build', () => {
    expect(evaluateMountLint({ ...build, screens: ['Other'] }, 'Sample', published)).toMatchObject({
      status: 'NOT-RUN',
      findings: [],
    })
  })
})
