import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const id = /^[A-Za-z0-9_-]{1,100}$/
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const handle = /^[A-Za-z0-9][\w-]{0,99}$/
const wiring =
  /^@([A-Za-z0-9][\w-]*) Wire this preview insert into the app source\. Resolve this thread only after the wiring is committed\. Payload: (.+)$/
const routed = new Set(['queued', 'coalesced', 'deferred'])

export function loadConfig({ doopUrl, canvasId, workspaceId, issueId, authorIds, agents, startAt }) {
  const origin = new URL(doopUrl)
  if (origin.protocol !== 'https:' || doopUrl !== origin.origin || !id.test(canvasId ?? '')) {
    throw new Error('Expected an HTTPS origin and a single Doop canvas ID')
  }
  if (!uuid.test(workspaceId ?? '') || !uuid.test(issueId ?? '')) {
    throw new Error('Expected Multica workspace and issue UUIDs')
  }
  if (
    !Array.isArray(authorIds) ||
    !authorIds.length ||
    !authorIds.every((author) => typeof author === 'string' && id.test(author))
  ) {
    throw new Error('Expected authorized Doop account IDs')
  }
  const entries = Object.entries(agents ?? {})
  if (
    !entries.length ||
    entries.length > 100 ||
    !entries.every(([name, ref]) => handle.test(name) && typeof ref === 'string' && uuid.test(ref))
  ) {
    throw new Error('Expected one to 100 mention aliases mapped to Multica agent UUIDs')
  }
  const refs = new Set(entries.map(([, ref]) => ref))
  const names = new Set(entries.map(([name]) => name.toLowerCase()))
  if (refs.size !== entries.length || names.size !== entries.length) throw new Error('Duplicate agent or alias')
  const since = Date.parse(startAt)
  if (typeof startAt !== 'string' || !startAt.endsWith('Z') || !Number.isFinite(since)) {
    throw new Error('Expected a UTC cutover timestamp')
  }
  return { doopUrl, canvasId, workspaceId, issueId, authorIds: new Set(authorIds), agents: entries, startAt: since }
}

function requestAgent(event, config) {
  const comment = event.comment
  if (
    event.actorKind !== 'user' ||
    !config.authorIds.has(event.fromUserId) ||
    !(event.at >= config.startAt) ||
    !comment ||
    comment.id !== event.commentId ||
    !id.test(event.commentId ?? '') ||
    comment.parentId ||
    event.parentId ||
    comment.frameId ||
    (comment.pageId !== `${config.canvasId}:page1` && !id.test(comment.pageId ?? '')) ||
    comment.resolvedAt ||
    comment.failedAt ||
    comment.forAgent ||
    typeof comment.text !== 'string' ||
    comment.text.length > 16_384
  )
    return null

  const match = wiring.exec(comment.text)
  if (!match) return null
  try {
    const payload = JSON.parse(match[2])
    if (id.test(payload?.frameId ?? '') && typeof payload.componentFqn === 'string') return match[1].toLowerCase()
  } catch {
    // Cut-off or edited text isn't a wiring request.
  }
  return null
}

async function relay(event, ref, config, io) {
  const key = `doop-wiring:${config.canvasId}:${event.commentId}`
  if (ref) {
    const link = new URL(`/c/${config.canvasId}`, config.doopUrl)
    link.searchParams.set('page', event.comment.pageId)
    link.searchParams.set('comment', event.commentId)
    const receipt = await io.post(
      key,
      `[@Wiring agent](mention://agent/${ref}) [Wire this preview insert](${link.href}).\n\n` +
        `Read Doop comment \`${event.commentId}\` on canvas \`${config.canvasId}\` for the wiring payload. ` +
        'Use the linked preview and this issue to identify the source. ' +
        'Resolve that Doop thread only after the wiring is committed and verified. For a request you cannot complete, leave the thread open.',
    )
    if (!uuid.test(receipt?.id ?? '')) throw new Error('Multica did not return a comment ID')
    const outcome = receipt.trigger_outcomes?.find((result) => result.target_id === ref)
    if (routed.has(outcome?.status)) return
    if (outcome?.status !== 'blocked') {
      // An idempotent replay has the comment ID but no create-time dispatch outcome.
      io.report(`Multica dispatch receipt unavailable for Doop comment ${event.commentId}`)
      return
    }
  }

  await io.doop('reply_to_comment', {
    canvas_id: config.canvasId,
    comment_id: event.commentId,
    client_request_id: `doop-wiring:${event.commentId}:unavailable`,
    agent_name: 'Wiring bridge',
    text: `[dsg:noitem:${event.commentId}] The wiring agent is unavailable. Pick an available agent and try again.`,
  })
}

export async function watchOnce(config, io) {
  const roster = await io.listAgents()
  const available = new Set(roster.filter((a) => a.runtime_bound && a.archived_at === null).map((a) => a.id))
  const agents = config.agents.filter(([, ref]) => available.has(ref)).map(([name, ref]) => ({ name, ref }))
  await io.doop('set_bridge_agents', { canvas_id: config.canvasId, agents })
  const events = await io.doop('list_unacked_comment_events', { canvas_id: config.canvasId, limit: 200 })
  const refs = new Map(agents.map(({ name, ref }) => [name.toLowerCase(), ref]))
  const done = []
  for (const event of events) {
    if (
      !Number.isSafeInteger(event.id) ||
      event.canvasId !== config.canvasId ||
      event.comment?.canvasId !== config.canvasId
    )
      continue
    try {
      const name = requestAgent(event, config)
      if (name) await relay(event, refs.get(name), config, io)
      done.push(event.id)
    } catch {
      io.report(`Wiring delivery needs retry for Doop event ${event.id}`)
    }
  }
  if (done.length) {
    const result = await io.doop('ack_comment_events', { ids: done })
    if (result.acked?.length !== done.length) throw new Error('Incomplete Doop acknowledgement')
  }
}

function connections(config, cli, doopKey) {
  const execute = promisify(execFile)
  const env = { ...process.env }
  delete env.DOOP_WATCHER_KEY
  const multica = async (args) => {
    const { stdout } = await execute(cli, ['--workspace-id', config.workspaceId, ...args, '--output', 'json'], {
      env,
      timeout: 15_000,
      maxBuffer: 16 * 1024 * 1024,
    })
    return JSON.parse(stdout)
  }
  return {
    async doop(name, args) {
      const response = await fetch(new URL('/mcp', config.doopUrl), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: {
          Authorization: `Bearer ${doopKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      })
      if (!response.ok) throw new Error(`${name} HTTP ${response.status}`)
      const { result } = await response.json()
      if (result?.isError || result?.content?.[0]?.type !== 'text') throw new Error(`${name} failed`)
      return JSON.parse(result.content[0].text)
    },
    listAgents: () => multica(['agent', 'list']),
    async post(key, body) {
      const directory = await mkdtemp(join(process.cwd(), '.bridge-watcher-'))
      const file = join(directory, 'request.md')
      try {
        await writeFile(file, body, { mode: 0o600 })
        return await multica([
          'issue',
          'comment',
          'add',
          config.issueId,
          '--content-file',
          file,
          '--idempotency-key',
          key,
        ])
      } finally {
        await unlink(file).catch((error) => {
          if (error.code !== 'ENOENT') throw error
        })
        await rmdir(directory)
      }
    },
    report: (message) => console.error(message),
  }
}

async function main() {
  const [, , path] = process.argv
  const { MULTICA_CLI_PATH: cli, DOOP_WATCHER_KEY: key } = process.env
  if (!path || !cli || !isAbsolute(cli) || !key || process.argv.length !== 3) {
    throw new Error('Set MULTICA_CLI_PATH and DOOP_WATCHER_KEY, then pass the path to the watcher config')
  }
  const config = loadConfig(JSON.parse(await readFile(path, 'utf8')))
  const io = connections(config, cli, key)
  for (;;) {
    try {
      await watchOnce(config, io)
    } catch {
      io.report('Wiring watcher cycle failed. Check Doop and Multica connectivity and permissions.')
    }
    await sleep(20_000)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error('Wiring watcher startup failed. Check the config file, CLI path and credentials.')
    process.exitCode = 1
  })
}
