import assert from 'node:assert/strict'
import { test } from 'vitest'
import { loadConfig, watchOnce } from './bridge-watcher.mjs'

const agentId = '15ceba99-10cd-4b84-ba59-145efb355138'
const issueId = 'ee8db166-5505-4d37-bb85-05bc05ca7111'
const config = loadConfig({
  doopUrl: 'https://example.test',
  canvasId: 'Sample',
  issueId,
  workspaceId: '30d6b85e-894a-456e-8673-b2e8fb206a2d',
  authorIds: ['editor'],
  agents: { 'Sample-Agent': agentId },
  startAt: '2026-12-29T00:00:00Z',
})

function event(id, changes = {}, comment = {}) {
  const commentId = `root-${id}`
  return {
    id,
    canvasId: config.canvasId,
    commentId,
    fromUserId: 'editor',
    actorKind: 'user',
    at: config.startAt + 1,
    ...changes,
    comment: {
      id: commentId,
      canvasId: config.canvasId,
      pageId: 'sample',
      text:
        '@Sample-Agent Wire this preview insert into the app source. ' +
        'Resolve this thread only after the wiring is committed. ' +
        'Payload: {"frameId":"frame","parentSourceRef":"Screen.kt:1","insertIndex":0,' +
        '"componentFqn":"sample.Label","currentProps":{},"missingBindings":[]}',
      ...comment,
    },
  }
}

function fixture(events, agents = [{ id: agentId, runtime_bound: true, archived_at: null }]) {
  const calls = []
  const multica = []
  const dispatches = new Set()
  return {
    calls,
    multica,
    dispatches,
    async listAgents() {
      return agents
    },
    async doop(name, args) {
      calls.push([name, args])
      if (name === 'set_bridge_agents') return { ok: true }
      if (name === 'list_unacked_comment_events') return events
      if (name === 'ack_comment_events') return { acked: args.ids }
      return { id: 'reply' }
    },
    async post(key, body) {
      multica.push([key, body])
      dispatches.add(key)
      return { id: issueId, trigger_outcomes: [{ target_id: agentId, status: 'queued' }] }
    },
    report(message) {
      calls.push(['warning', message])
    },
  }
}

test('publishes the available alias and hands the exact preview thread to the configured agent', async () => {
  const io = fixture([event(1)])
  await watchOnce(config, io)
  assert.deepEqual(io.calls[0], [
    'set_bridge_agents',
    { canvas_id: 'Sample', agents: [{ ref: agentId, name: 'Sample-Agent' }] },
  ])
  assert.equal(io.multica.length, 1)
  assert.equal(io.multica[0][0], 'doop-wiring:Sample:root-1')
  assert.match(io.multica[0][1], new RegExp(`mention://agent/${agentId}`))
  assert.match(io.multica[0][1], /https:\/\/example.test\/c\/Sample\?page=sample&comment=root-1/)
  assert.doesNotMatch(io.multica[0][1], /Screen\.kt/)
  assert.deepEqual(io.calls.at(-1), ['ack_comment_events', { ids: [1] }])
  assert.ok(io.calls.every(([name]) => name !== 'resolve_comment'))
})

test('relays a request on the default page and keeps its exact page ID in the link', async () => {
  const pageId = `${config.canvasId}:page1`
  const io = fixture([event(1, {}, { pageId })])
  await watchOnce(config, io)
  assert.equal(io.multica.length, 1)
  assert.match(io.multica[0][1], /https:\/\/example.test\/c\/Sample\?page=Sample%3Apage1&comment=root-1/)
  assert.deepEqual(io.calls.at(-1), ['ack_comment_events', { ids: [1] }])
})

test('old, agent-authored, unauthorized, closed and unrelated comments cannot invoke the watcher', async () => {
  const events = [
    event(1, { at: config.startAt - 1 }),
    event(2, { actorKind: 'agent' }),
    event(3, { fromUserId: 'viewer' }),
    event(4, {}, { resolvedAt: 1 }),
    event(5, {}, { text: '@Sample-Agent hello' }),
    event(6, { parentId: 'other' }),
    event(7, {}, { forAgent: true }),
    event(8, { canvasId: 'other' }),
    event(9, {}, { pageId: 'other:page1' }),
  ]
  const io = fixture(events)
  await watchOnce(config, io)
  assert.equal(io.multica.length, 0)
  assert.deepEqual(io.calls.at(-1), ['ack_comment_events', { ids: [1, 2, 3, 4, 5, 6, 7, 9] }])
})

test('a vanished agent disappears from the picker and the existing request can be retried', async () => {
  const io = fixture([event(1)], [])
  await watchOnce(config, io)
  assert.deepEqual(io.calls[0][1].agents, [])
  assert.equal(io.multica.length, 0)
  assert.match(io.calls.find(([name]) => name === 'reply_to_comment')[1].text, /^\[dsg:noitem:root-1\]/)
})

test('a lost delivery response retries the same key while other events continue', async () => {
  const io = fixture([event(1), event(2)])
  const post = io.post.bind(io)
  io.post = async (key, body) => {
    const first = !io.dispatches.has(key)
    const result = await post(key, body)
    if (key.endsWith('root-1') && first) throw new Error('lost response')
    return first ? result : { id: issueId }
  }
  await watchOnce(config, io)
  assert.deepEqual(io.calls.at(-1), ['ack_comment_events', { ids: [2] }])
  await watchOnce(config, io)
  assert.deepEqual(io.calls.at(-1), ['ack_comment_events', { ids: [1, 2] }])
  assert.equal(io.dispatches.size, 2)
  assert.equal(io.calls.filter(([name]) => name === 'reply_to_comment').length, 0)
})

test('a blocked mention reports failure in Doop and does not resolve the thread', async () => {
  const io = fixture([event(1)])
  io.post = async () => ({ id: issueId, trigger_outcomes: [{ target_id: agentId, status: 'blocked' }] })
  await watchOnce(config, io)
  const reply = io.calls.find(([name]) => name === 'reply_to_comment')[1]
  assert.equal(reply.client_request_id, 'doop-wiring:root-1:unavailable')
  assert.match(reply.text, /^\[dsg:noitem:root-1\]/)
  assert.deepEqual(io.calls.at(-1), ['ack_comment_events', { ids: [1] }])
})
