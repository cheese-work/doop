// In-memory GitHub + Multica for the owner-command tests (CHE-11272). It enforces what the real service enforces
// that the wrapper relies on: a fast-forward-only ref update, an active deletion rule blocking a ref delete, an active
// update rule blocking a ref update, and a 404 for a missing resource. Nothing here talks to the network.

export const sha = (c: string) => c.repeat(40)
export const M = sha('1')
export const U = sha('2')
export const OLD_TIP_A = sha('3')
export const UPSTREAM = sha('4')
export const V = sha('5')
export const STRANGER = sha('6')

export const REPO = 'cheese-work/doop'

type Json = any // eslint-disable-line @typescript-eslint/no-explicit-any
export interface Call {
  method: string
  path: string
  body?: Json
}

export function baseConfig(): Json {
  return {
    repo: REPO,
    oldBranch: 'cheese/main',
    newBranch: 'main',
    upstreamBranch: 'upstream-main',
    u: U,
    m: M,
    oldTips: [M, OLD_TIP_A],
    archiveTag: 'archive/main-pre-unification-2026-12',
    runnerGroupId: 11,
    environments: ['c00-doop', 'ghcr'],
    rulesets: { main: 26093168, old: 27606881 },
    project: { id: 'a8809cf1-12d8-4e75-82ce-f398d6004e24', resourceId: '39ee9169-f8a2-48e9-b51c-bebc91580fe1' },
    parentIssue: 'CHE-11243',
    approvals: { cheeseFinalReview: 'comment-1', independentReview: 'comment-2' },
    mergeBotActorIds: ['999'],
    receipt: { digest: `sha256:${'a'.repeat(64)}`, health: true, marker: true },
  }
}

export function makeWorld() {
  const w: Json = {
    calls: [] as Call[],
    mcalls: [] as string[][],
    repo: { default_branch: 'cheese/main', permissions: { admin: true } },
    refs: { 'heads/cheese/main': U, 'heads/main': M, 'heads/upstream-main': UPSTREAM } as Record<string, string>,
    tags: {} as Record<string, string>,
    // parents: every commit listed with its first parent chain, so compare() can answer by ancestry
    parent: { [U]: OLD_TIP_A, [OLD_TIP_A]: M, [M]: null, [UPSTREAM]: null, [V]: U, [STRANGER]: M } as Record<
      string,
      string | null
    >,
    group: {
      id: 11,
      restricted_to_workflows: true,
      selected_workflows: [
        `${REPO}/.github/workflows/cd-deploy.yml@refs/heads/cheese/main`,
        `${REPO}/.github/workflows/image.yml@refs/heads/cheese/main`,
        `other-org/other-repo/.github/workflows/deploy.yml@refs/heads/cheese/main`,
        `${REPO}-sibling/.github/workflows/x.yml@refs/heads/cheese/main`,
      ],
    },
    envs: {
      'c00-doop': [{ id: 1, name: 'cheese/main', type: 'branch' }],
      ghcr: [{ id: 2, name: 'cheese/main', type: 'branch' }],
    } as Record<string, Json[]>,
    nextPolicyId: 10,
    rulesets: {
      26093168: {
        id: 26093168,
        name: 'main-gate',
        target: 'branch',
        enforcement: 'evaluate',
        bypass_actors: [],
        conditions: { ref_name: { include: ['refs/heads/cheese/main'], exclude: [] } },
        rules: [
          { type: 'deletion' },
          { type: 'non_fast_forward' },
          { type: 'pull_request', parameters: { required_review_thread_resolution: true } },
          {
            type: 'required_status_checks',
            parameters: {
              strict_required_status_checks_policy: false,
              required_status_checks: [
                { context: 'commit-message' },
                { context: 'typecheck' },
                { context: 'lint' },
                { context: 'build' },
                { context: 'tests' },
                { context: 'merge_queue' },
                { context: 'cla' },
                { context: 'tests (shard 1/4)' },
              ],
            },
          },
        ],
      },
      27606881: {
        id: 27606881,
        name: 'old-lock',
        target: 'branch',
        enforcement: 'active',
        bypass_actors: [],
        conditions: { ref_name: { include: ['refs/heads/cheese/main'], exclude: [] } },
        rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }],
      },
    } as Record<number, Json>,
    orgRulesets: [{ id: 5, enforcement: 'active', conditions: { ref_name: { include: ['~DEFAULT_BRANCH'] } } }],
    variable: { name: 'DOOP_DEPLOY_TRAIN', value: 'on' },
    runs: { image: [{ id: 77, head_sha: U, head_branch: 'cheese/main', conclusion: 'success' }] } as Json,
    d2Counts: { queued: 0, in_progress: 0, waiting: 0, pending: 0, requested: 0 } as Record<string, number | undefined>,
    deployments: [{ id: 501 }] as Json[],
    deploymentState: 'success',
    pulls: [] as Json[],
    resource: {
      id: '39ee9169-f8a2-48e9-b51c-bebc91580fe1',
      resource_type: 'github_repo',
      ref: 'cheese/main',
      default_branch_hint: 'cheese/main',
      resource_ref: { url: `https://github.com/${REPO}.git`, token: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789' },
    } as Json,
    parentIssue: { id: 'CHE-11243', metadata: {} } as Json,
    // fault injection
    fail: [] as Array<(c: Call) => { status: number; body?: Json } | undefined>,
    afterWrite: undefined as undefined | ((n: number, w: Json) => void),
    ignore: [] as Array<(c: Call) => boolean>,
    multicaFail: undefined as undefined | ((args: string[]) => Error | undefined),
    writes: 0,
  }
  return w
}

const ancestors = (w: Json, s: string): Set<string> => {
  const out = new Set<string>()
  let cur: string | null | undefined = s
  while (cur) {
    out.add(cur)
    cur = w.parent[cur]
  }
  return out
}

const has = (rs: Json, type: string) => rs.enforcement === 'active' && rs.rules.some((r: Json) => r.type === type)
const covers = (rs: Json, branch: string) => rs.conditions.ref_name.include.includes(`refs/heads/${branch}`)

export function fakeGh(w: Json) {
  return ({ method, path, body }: { method: string; path: string; body?: Json }) => {
    const call: Call = { method, path, body }
    w.calls.push(call)
    for (const f of w.fail) {
      const r = f(call)
      if (r) return { status: r.status, body: r.body ?? null }
    }
    const ok = (b: Json, status = 200) => ({ status, body: b })
    const isWrite = method !== 'GET'
    const done = (r: { status: number; body: Json }) => {
      if (isWrite && r.status < 300) {
        w.writes++
        w.afterWrite?.(w.writes, w)
      }
      return r
    }
    const bare = path.split('?')[0]!
    let m: RegExpExecArray | null
    const swallowed = isWrite && w.ignore.some((f: (c: Call) => boolean) => f(call))

    if (method === 'GET' && bare === `repos/${REPO}`) return ok(w.repo)
    if (method === 'PATCH' && bare === `repos/${REPO}`) {
      if (!swallowed) w.repo.default_branch = body.default_branch
      return done(ok(w.repo))
    }
    if ((m = /^repos\/[^/]+\/[^/]+\/git\/ref\/(.+)$/.exec(bare)) && method === 'GET') {
      const name = m[1]!
      if (name.startsWith('tags/')) {
        const t = w.tags[name.slice(5)]
        return t
          ? ok({ ref: `refs/${name}`, object: { sha: t, type: 'commit' } })
          : { status: 404, body: { message: 'Not Found' } }
      }
      const r = w.refs[name]
      return r
        ? ok({ ref: `refs/${name}`, object: { sha: r, type: 'commit' } })
        : { status: 404, body: { message: 'Not Found' } }
    }
    if (method === 'POST' && bare === `repos/${REPO}/git/refs`) {
      if (!swallowed) w.tags[String(body.ref).replace('refs/tags/', '')] = body.sha
      return done(ok({}, 201))
    }
    if ((m = /^repos\/[^/]+\/[^/]+\/git\/refs\/(.+)$/.exec(bare))) {
      const name = m[1]!
      if (method === 'PATCH') {
        const cur = w.refs[name]
        if (
          name === 'heads/cheese/main' &&
          Object.values(w.rulesets).some((rs: Json) => has(rs, 'update') && covers(rs, 'cheese/main'))
        )
          return { status: 422, body: { message: 'locked' } }
        if (body.force !== false) return { status: 422, body: { message: 'force refused by the test world' } }
        if (!ancestors(w, body.sha).has(cur)) return { status: 422, body: { message: 'Update is not a fast forward' } }
        if (!swallowed) w.refs[name] = body.sha
        return done(ok({ object: { sha: body.sha } }))
      }
      if (method === 'DELETE') {
        const branch = name.replace('heads/', '')
        if (Object.values(w.rulesets).some((rs: Json) => has(rs, 'deletion') && covers(rs, branch)))
          return { status: 422, body: { message: 'Cannot delete a protected branch' } }
        delete w.refs[name]
        return done({ status: 204, body: null })
      }
    }
    if ((m = /^repos\/[^/]+\/[^/]+\/compare\/([^.]+(?:\.[^.]+)*)\.\.\.(.+)$/.exec(bare))) {
      const [baseName, headName] = [m[1]!, m[2]!]
      const resolve = (n: string) => (/^[0-9a-f]{40}$/.test(n) ? n : w.refs[`heads/${n}`])
      const [b, h] = [resolve(baseName), resolve(headName)]
      if (!b || !h) return { status: 404, body: { message: 'Not Found' } }
      const [ba, ha] = [ancestors(w, b), ancestors(w, h)]
      if (b === h) return ok({ status: 'identical', ahead_by: 0, behind_by: 0 })
      if (ha.has(b)) return ok({ status: 'ahead', ahead_by: ha.size - ba.size, behind_by: 0 })
      if (ba.has(h)) return ok({ status: 'behind', ahead_by: 0, behind_by: ba.size - ha.size })
      return ok({ status: 'diverged', ahead_by: 1, behind_by: 1 })
    }
    if (method === 'GET' && (m = /^orgs\/([^/]+)\/actions\/runner-groups\/(\d+)$/.exec(bare))) return ok(w.group)
    if (method === 'PATCH' && /^orgs\/[^/]+\/actions\/runner-groups\/\d+$/.test(bare)) {
      if (!swallowed) {
        w.group.selected_workflows = body.selected_workflows
        w.group.restricted_to_workflows = body.restricted_to_workflows
      }
      return done(ok(w.group))
    }
    if ((m = /^repos\/[^/]+\/[^/]+\/environments\/([^/]+)\/deployment-branch-policies(?:\/(\d+))?$/.exec(bare))) {
      const env = m[1]!
      if (method === 'GET') return ok({ total_count: w.envs[env].length, branch_policies: w.envs[env] })
      if (method === 'POST') {
        if (!swallowed) w.envs[env].push({ id: w.nextPolicyId++, name: body.name, type: body.type })
        return done(ok({}, 201))
      }
      if (method === 'DELETE') {
        w.envs[env] = w.envs[env].filter((p: Json) => String(p.id) !== m![2])
        return done({ status: 204, body: null })
      }
    }
    if ((m = /^repos\/[^/]+\/[^/]+\/rulesets\/(\d+)$/.exec(bare))) {
      const id = Number(m[1])
      const rs = w.rulesets[id]
      if (method === 'GET') return rs ? ok(rs) : { status: 404, body: { message: 'Not Found' } }
      if (method === 'PUT') {
        if (!swallowed)
          for (const k of ['name', 'target', 'enforcement', 'bypass_actors', 'conditions', 'rules'])
            if (body[k] !== undefined) rs[k] = JSON.parse(JSON.stringify(body[k]))
        return done(ok(rs))
      }
      if (method === 'DELETE') {
        delete w.rulesets[id]
        return done({ status: 204, body: null })
      }
    }
    if (method === 'GET' && /^orgs\/[^/]+\/rulesets$/.test(bare)) return ok(w.orgRulesets)
    if (method === 'GET' && bare.endsWith('/actions/variables/DOOP_DEPLOY_TRAIN')) return ok(w.variable)
    if (method === 'PATCH' && bare.endsWith('/actions/variables/DOOP_DEPLOY_TRAIN')) {
      if (!swallowed) w.variable.value = body.value
      return done({ status: 204, body: null })
    }
    if (method === 'GET' && bare.endsWith('/actions/workflows/image.yml/runs'))
      return ok({ workflow_runs: w.runs.image })
    if (method === 'GET' && bare.endsWith('/actions/workflows/cd-deploy.yml/runs')) {
      const status = /status=([a-z_]+)/.exec(path)![1]!
      const n = w.d2Counts[status]
      return ok(n === undefined ? {} : { total_count: n, workflow_runs: [] })
    }
    if (method === 'GET' && bare.endsWith('/deployments')) return ok(w.deployments)
    if (method === 'GET' && /\/deployments\/\d+\/statuses$/.test(bare)) return ok([{ state: w.deploymentState }])
    if (method === 'GET' && bare.endsWith('/pulls')) return ok(w.pulls)
    return { status: 404, body: { message: `fake has no route for ${method} ${path}` } }
  }
}

export function fakeMultica(w: Json) {
  return (args: string[]) => {
    w.mcalls.push(args)
    const err = w.multicaFail?.(args)
    if (err) throw err
    if (args[0] === 'issue' && args[1] === 'get') return w.parentIssue
    if (args[0] === 'project' && args[1] === 'resource' && args[2] === 'list') return [w.resource]
    if (args[0] === 'project' && args[1] === 'resource' && args[2] === 'update') {
      const at = (f: string) => args[args.indexOf(f) + 1]
      if (args.includes('--ref')) w.resource.ref = at('--ref')
      if (args.includes('--default-branch-hint')) w.resource.default_branch_hint = at('--default-branch-hint')
      w.writes++
      w.afterWrite?.(w.writes, w)
      return w.resource
    }
    throw new Error(`fake multica has no route for ${args.join(' ')}`)
  }
}

export const writesOf = (w: Json): Call[] => w.calls.filter((c: Call) => c.method !== 'GET')
