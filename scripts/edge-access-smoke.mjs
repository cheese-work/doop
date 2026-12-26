// RC-549: checks the Cloudflare Access rules from outside, read only. GET without credentials, redirects not
// followed. A public path must return its expected origin status and content type; a private path must redirect
// to Access. No answer or a 5xx is an error of its own, never a pass. Paths are in deploy/cd/edge-access.json; a path with `routeGroup` is required only
// when the candidate's smoke-routes.json has that group (that is, the candidate serves the route).
//
//   CANDIDATE_ROUTES=deploy/cd/smoke-routes.json node scripts/edge-access-smoke.mjs
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const toAccess = (res, url) => {
  const location = res.headers.get('location')
  return (
    res.status >= 300 &&
    res.status < 400 &&
    !!location &&
    new URL(location, url).hostname.endsWith('.cloudflareaccess.com')
  )
}

export async function checkEdge({
  config,
  routeGroups,
  baseUrl = config.baseUrl,
  fetchImpl = fetch,
  timeoutMs = 15_000,
}) {
  const check = async (access, { path: route, expectedStatus, expectedContentType }) => {
    const url = new URL(route, baseUrl)
    let res
    try {
      res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
      await res.body?.cancel()
    } catch (e) {
      return { access, path: route, verdict: 'error', detail: `no answer: ${e.cause?.message ?? e.message}` }
    }
    const detail = `status ${res.status}${toAccess(res, url) ? ', Access login' : ''}`
    if (res.status >= 500) return { access, path: route, verdict: 'error', detail }
    const originResponse =
      res.status === expectedStatus && res.headers.get('content-type')?.split(';')[0].trim() === expectedContentType
    const ok = access === 'private' ? toAccess(res, url) : !toAccess(res, url) && originResponse
    return { access, path: route, verdict: ok ? 'pass' : 'fail', detail }
  }
  const served = config.public.filter((p) => !p.routeGroup || routeGroups.includes(p.routeGroup))
  const results = await Promise.all([
    ...served.map((p) => check('public', p)),
    ...config.private.map((p) => check('private', p)),
  ])
  return { ok: results.every((r) => r.verdict === 'pass'), results }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
  const here = path.dirname(fileURLToPath(import.meta.url))
  const config = json(path.join(here, '../deploy/cd/edge-access.json'))
  const candidate = process.env.CANDIDATE_ROUTES ?? path.join(here, '../deploy/cd/smoke-routes.json')
  const { ok, results } = await checkEdge({ config, routeGroups: json(candidate).groups.map((g) => g.group) })
  console.log(`edge access: ${config.baseUrl}`)
  for (const r of results)
    console.log(`${r.verdict.toUpperCase().padEnd(5)} ${r.access.padEnd(7)} ${r.path} (${r.detail})`)
  if (!ok) process.exitCode = 1
}
