import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/* `yaml` is only a transitive dependency, so assert on the text: each check
   names a property CHE-4584 requires of the image pipeline. */
const wf = readFileSync('.github/workflows/image.yml', 'utf8')
const ci = readFileSync('.github/workflows/ci.yml', 'utf8')

/** Resolves the `${{ }}` parts of a concurrency group: context names, quoted literals, `==`, `&&` and `||`. */
function resolveGroup(group: string, ctx: Record<string, string>): string {
  const value = (t: string) => (/^'.*'$/.test(t) ? t.slice(1, -1) : (ctx[t] ?? ''))
  const term = (t: string) => {
    const [a, b] = t.split('==').map((x) => x.trim())
    return b === undefined ? value(a!) : String(value(a!) === value(b))
  }
  const and = (t: string) =>
    t.split('&&').reduce<string>((acc, x, i) => (i > 0 && (!acc || acc === 'false') ? acc : term(x.trim())), '')
  const or = (expr: string) =>
    expr.split('||').reduce<string>((acc, x) => (acc && acc !== 'false' ? acc : and(x.trim())), '')
  return group.replace(/\$\{\{(.+?)\}\}/g, (_m, expr: string) => or(expr.trim()))
}

describe('image workflow', () => {
  it('runs only on pushes to cheese/main (and by hand), never on pull requests', () => {
    expect(wf).toMatch(/push:\s*\n\s*branches: \[cheese\/main\]/)
    expect(wf).toContain('workflow_dispatch')
    expect(wf).not.toContain('pull_request')
  })

  it('gates the image on the existing CI suite, reused rather than copied', () => {
    expect(wf).toContain('uses: ./.github/workflows/ci.yml')
    expect(ci).toMatch(/on:[\s\S]*workflow_call:/)
    expect(wf).toMatch(/needs: ci/)
  })

  it('builds the existing Dockerfile on a GitHub runner and pushes to GHCR', () => {
    expect(wf).toContain('runs-on: ubuntu-latest')
    expect(wf).toContain('docker/build-push-action@')
    expect(wf).toContain('ghcr.io/${{ github.repository }}')
    expect(wf).toContain('push: true')
    // The build never runs on a deploy host. Only the deploy job (slice B,
    // tests/deployWorkflow.test.ts) may name the C00 runner.
    const image = /^ {2}image:\n([\s\S]*?)(?=^ {2}[a-z][a-z0-9-]*:\n|(?![\s\S]))/m.exec(wf)?.[1] ?? ''
    expect(image).not.toMatch(/runs-on:.*(c00|self-hosted)/i)
  })

  it('takes least-privilege token permissions and never lets a fork push', () => {
    expect(wf).toContain('packages: write')
    expect(wf).toMatch(/permissions:\s*\n\s*contents: read/)
    expect(wf).toContain("github.repository == 'cheese-work/doop'")
  })

  it('gives every merge its own concurrency group, so a queued run is never replaced', () => {
    /* One shared group keeps at most one pending run: a third merge would
       cancel the second's pending run, and that SHA would get no image. */
    expect(wf).toMatch(/group: image-\$\{\{ github\.sha \}\}/)
    expect(wf).not.toMatch(/group: image-\$\{\{ github\.ref \}\}/)
    expect(wf).toContain('cancel-in-progress: false')
  })

  it('keeps the CI it calls out of the standalone CI group, one group per merge (RC-258)', () => {
    /* A called workflow's concurrency runs with the caller's github context. With `ci-${{ github.ref }}` every merge
       put the standalone CI run and Image's ci job in one group `ci-refs/heads/cheese/main`, and one of them was
       cancelled: Image 50746195253 (48bd266) and 50746111251 (4579824), CI 50744468920 (f85af43). */
    const group = /^concurrency:\s*\n\s*group: (.+)$/m.exec(ci)?.[1] ?? ''
    const ctx = (workflow: string, sha: string, ref = 'refs/heads/cheese/main') => ({
      'github.workflow': workflow,
      'github.sha': sha,
      'github.ref': ref,
    })
    // The group tells the two apart by the caller's name.
    expect(wf).toMatch(/^name: Image$/m)
    const standalone = resolveGroup(group, ctx('CI', 'a1'))
    expect(resolveGroup(group, ctx('Image', 'a1'))).not.toBe(standalone)
    // Image's own group is per SHA (above), so the ci job it calls is too: quick merges never replace one another.
    expect(resolveGroup(group, ctx('Image', 'a1'))).not.toBe(resolveGroup(group, ctx('Image', 'b2')))
    // Pull requests and standalone pushes keep one group per ref (R2, and "one running, one pending" on main).
    expect(resolveGroup(group, ctx('CI', 'b2'))).toBe(standalone)
    expect(resolveGroup(group, ctx('CI', 'c3', 'refs/pull/9/merge'))).toBe(
      resolveGroup(group, ctx('CI', 'd4', 'refs/pull/9/merge')),
    )
  })

  it('declares its ci-policy class: a per-SHA, never-cancelled publish is a deploy', () => {
    /* The base ci-policy gate (D-1) fails an unclassified workflow, and its
       main-build class forbids the per-SHA group above. */
    expect(wf).toMatch(/^# ci-policy: class=deploy$/m)
  })

  it('records digest and source SHA as an evidence artifact', () => {
    expect(wf).toContain('steps.build.outputs.digest')
    expect(wf).toContain('scripts/image-evidence.mjs')
    expect(wf).toContain('actions/upload-artifact@')
  })
})
