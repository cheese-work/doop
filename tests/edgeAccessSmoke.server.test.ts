import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { spawn } from 'node:child_process'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs script, no type declarations
import { checkEdge } from '../scripts/edge-access-smoke.mjs'

type Result = { path: string; verdict: string }

/* RC-549: the outside check of the Cloudflare Access rules, against a fake edge. */
const config = JSON.parse(readFileSync('deploy/cd/edge-access.json', 'utf8'))
const LOGIN = 'https://team.cloudflareaccess.com/cdn-cgi/access/login/x'
const MOUNT = '/api/mount-files/none/apps/demo/main/meta.json'
const healthyBypass = ['/mcp', '/.well-known/', '/api/auth/mcp/']

let server: Server | undefined
afterEach(() => {
  server?.closeAllConnections()
  server?.close()
})

/** Access in front of everything but `bypass`; `override` answers a path itself (false: leave it to the edge). */
async function edge(bypass: string[], override: Record<string, number | 'hang'> = {}) {
  const seen: (string | undefined)[] = []
  server = createServer((req, res) => {
    seen.push(req.method, req.headers.cookie, req.headers.authorization)
    const url = req.url ?? ''
    const forced = override[url]
    if (forced === 'hang') return
    if (forced) return void res.writeHead(forced).end()
    if (bypass.some((prefix) => url.startsWith(prefix))) {
      const status = url === '/mcp' ? 405 : url.startsWith('/api/mount-files/') ? 401 : 200
      return void res.writeHead(status, { 'content-type': 'application/json' }).end('null')
    }
    res.writeHead(302, { location: LOGIN }).end()
  })
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done))
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen }
}

const run = async (baseUrl: string, routeGroups: string[] = []) => {
  const out = await checkEdge({ config, routeGroups, baseUrl, timeoutMs: 500 })
  return {
    ...out,
    bad: (out.results as Result[]).filter((r) => r.verdict !== 'pass').map((r) => `${r.verdict} ${r.path}`),
  }
}

describe('edge access smoke', () => {
  it('passes a healthy edge, with GET only and no credentials', async () => {
    const { baseUrl, seen } = await edge(healthyBypass)
    expect(await run(baseUrl)).toMatchObject({ ok: true, bad: [] })
    expect(new Set(seen)).toEqual(new Set(['GET', undefined]))
  })

  it('fails a Cloudflare 403 on discovery, including the CLI exit code', async () => {
    const { baseUrl } = await edge(healthyBypass, { '/.well-known/oauth-protected-resource': 403 })
    expect(await run(baseUrl)).toMatchObject({ ok: false, bad: ['fail /.well-known/oauth-protected-resource'] })
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      const realFetch = globalThis.fetch
      globalThis.fetch = (url, options) => realFetch(new URL(new URL(url).pathname, ${JSON.stringify(baseUrl)}), options)
      process.argv[1] = new URL('./scripts/edge-access-smoke.mjs', import.meta.url).pathname
      await import('./scripts/edge-access-smoke.mjs')
    `,
      ],
      { stdio: 'ignore' },
    )
    expect(
      await new Promise((resolve, reject) => {
        child.on('error', reject)
        child.on('exit', resolve)
      }),
    ).toBe(1)
  })

  it('accepts the expected mount sentinel response and rejects an edge block', async () => {
    const { baseUrl } = await edge([...healthyBypass, '/api/mount-files/'])
    expect((await run(baseUrl, ['/api/mount-files'])).ok).toBe(true)
    server?.closeAllConnections()
    server?.close()
    const blocked = await edge([...healthyBypass, '/api/mount-files/'], { [MOUNT]: 403 })
    expect(await run(blocked.baseUrl, ['/api/mount-files'])).toMatchObject({ ok: false, bad: [`fail ${MOUNT}`] })
  })

  it.each([
    '/mcp',
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-authorization-server',
    '/api/auth/mcp/get-session',
  ])('rejects an unexpected origin status for %s', async (route) => {
    const { baseUrl } = await edge(healthyBypass, { [route]: 401 })
    expect(await run(baseUrl)).toMatchObject({ ok: false, bad: [`fail ${route}`] })
  })

  it('rejects an HTML block page even with the expected status', async () => {
    const out = await checkEdge({
      config,
      routeGroups: [],
      fetchImpl: (url: URL) =>
        Promise.resolve(
          new Response(
            'blocked',
            url.pathname === '/mcp'
              ? { status: 405, headers: { 'content-type': 'text/html' } }
              : { status: 302, headers: { location: LOGIN } },
          ),
        ),
    })
    expect(out.ok).toBe(false)
    expect(out.results).toContainEqual(expect.objectContaining({ path: '/mcp', verdict: 'fail' }))
  })

  it('fails a missing Bypass rule', async () => {
    const { baseUrl } = await edge(['/mcp', '/.well-known/'])
    expect(await run(baseUrl)).toMatchObject({ ok: false, bad: ['fail /api/auth/mcp/get-session'] })
  })

  it('fails a rule that is too wide', async () => {
    const { baseUrl } = await edge([...healthyBypass, '/api/'])
    expect((await run(baseUrl)).bad).toEqual(['fail /api/me', 'fail /api/auth/get-session'])
  })

  it('reports a timeout and a 5xx as errors, never as a pass', async () => {
    const { baseUrl } = await edge(healthyBypass, { '/mcp': 'hang', '/settings': 503 })
    expect(await run(baseUrl)).toMatchObject({ ok: false, bad: ['error /mcp', 'error /settings'] })
  })

  it('does not require the mount-files rule for a candidate without the route', async () => {
    const { baseUrl } = await edge(healthyBypass)
    const out = await run(baseUrl, ['/api/mounts'])
    expect(out.ok).toBe(true)
    expect((out.results as Result[]).map((r) => r.path)).not.toContain(MOUNT)
  })

  it('requires it once the candidate has the route', async () => {
    const { baseUrl } = await edge(healthyBypass)
    expect(await run(baseUrl, ['/api/mount-files'])).toMatchObject({ ok: false, bad: [`fail ${MOUNT}`] })
  })
})

describe('cd-deploy.yml edge-access job', () => {
  const d2 = readFileSync('.github/workflows/cd-deploy.yml', 'utf8')
  const job = d2.slice(d2.indexOf('\n  edge-access:\n'), d2.indexOf('\n  deploy:\n'))

  it('runs hosted before the deploy job, which waits for it', () => {
    expect(job).toContain('runs-on: ubuntu-latest')
    expect(job).toContain('node control/scripts/edge-access-smoke.mjs')
    expect(job).toContain('CANDIDATE_ROUTES: candidate/deploy/cd/smoke-routes.json')
    expect(d2).toMatch(/^ {2}deploy:\n {4}needs: \[admit, edge-access\]$/m)
  })
})
