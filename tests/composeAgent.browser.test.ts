import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { pagePerTest, fixtureUrl } from './browser'
import { findBrowserPath } from '../server/screenshot'
import { mountMarkerHtml } from '../shared/mountApps'
import type { ComposeCommand } from '../shared/composeAgent'

describe.skipIf(!findBrowserPath())('agent Compose transport in Chromium', () => {
  const pages = pagePerTest()
  it('reads a mounted source and PNG, applies a change and undoes it through the isolated iframe', async () => {
    const page = await pages.open()
    const html = readFileSync('tests/fixtures/neutralMountPage.html', 'utf8').replace(
      "type: 'mount:source',",
      "type: 'mount:source', reqId: m.reqId,",
    )
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const path = new URL(request.url()).pathname
      if (path === '/api/mount-origin')
        return request.respond({ status: 200, contentType: 'application/json', body: '{"origin":null}' })
      if (path.startsWith('/api/mounts/apps/compose/main/'))
        await request.respond({
          status: 200,
          contentType: path.endsWith('meta.json') ? 'application/json' : 'text/html',
          body: path.endsWith('meta.json') ? JSON.stringify({ buildId: 'b1' }) : html,
        })
      else if (path.endsWith('/mount-picture')) await request.respond({ status: 404 })
      else await request.continue()
    })
    await page.goto(fixtureUrl('composeAgent.html'))
    await page.waitForFunction(() => 'mountHarness' in window)
    const url = '/api/mounts/apps/compose/main/?screen=Home'
    await page.evaluate((html) => {
      const harness = (window as unknown as { mountHarness: { seed: (f: unknown) => void } }).mountHarness
      harness.seed({
        id: 'f',
        canvasId: 'c',
        name: 'Home',
        x: 0,
        y: 0,
        width: 390,
        height: 844,
        html,
        createdAt: 0,
        updatedAt: 0,
        updatedBy: 'u',
      })
    }, mountMarkerHtml(url))
    await page.waitForSelector('[data-testid="neutral-extension-mount"]')
    await page.waitForFunction(() =>
      (window as unknown as { mountHarness: { ready: () => boolean } }).mountHarness.ready(),
    )
    const run = (command: ComposeCommand) =>
      page.evaluate(async (command) => {
        const result = await (
          window as unknown as { composeTest: (c: ComposeCommand) => Promise<unknown> }
        ).composeTest(command)
        return result as {
          source: { filePath: string; content: string; sha256: string }
          png: string
          replayBaseSha256?: string
          undo: { content: string; base_sha256: string }
        }
      }, command)
    const before = await run({ frameId: 'f', url })
    expect(Buffer.from(before.png, 'base64').subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    const after = await run({
      frameId: 'f',
      url,
      filePath: before.source.filePath,
      content: before.source.content + 'new',
      baseSha256: before.source.sha256,
    })
    expect(after.source.content).toBe(before.source.content + 'new')
    const undone = await run({
      frameId: 'f',
      url,
      filePath: before.source.filePath,
      content: after.undo.content,
      baseSha256: after.undo.base_sha256,
    })
    expect(undone.source.content).toBe(before.source.content)
    const contents = [before.source.content + 'one', before.source.content + 'onetwo', before.source.content + 'one']
    const previews = contents.map((content, i) => ({
      frameId: 'f',
      url,
      filePath: before.source.filePath,
      content,
      baseSha256: 'sha-' + (i === 0 ? before.source.content.length : contents[i - 1]!.length),
      replay: true,
      buildId: 'b1',
      previewId: 'browser-' + i,
    }))
    const sync = (commands: ComposeCommand[]) =>
      page.evaluate(async (commands) => {
        await Promise.all(
          commands.map((c) =>
            (
              window as unknown as {
                composeSync: (command: ComposeCommand) => Promise<unknown>
              }
            ).composeSync(c),
          ),
        )
      }, commands)
    await sync(previews)
    expect((await run({ frameId: 'f', url })).source.content).toBe(contents[2])
    const afterEviction = {
      frameId: 'f',
      url,
      filePath: before.source.filePath,
      content: contents[2] + 'after-eviction',
      baseSha256: 'sha-' + contents[2]!.length,
    }
    const accepted = await run(afterEviction)
    const checkpoint = {
      ...afterEviction,
      replay: true,
      buildId: 'b1',
      previewId: 'post-eviction',
      replayBaseSha256: accepted.replayBaseSha256,
    }
    expect(checkpoint.replayBaseSha256).toBe(before.source.sha256)
    // Reload the whole viewer: init delivers all accepted commands to a fresh module cache.
    await page.reload()
    await page.waitForFunction(() => 'mountHarness' in window)
    await sync([checkpoint]) // only the post-eviction command is retained; received before the frame exists, like init before mount readiness
    await page.evaluate((html) => {
      ;(window as unknown as { mountHarness: { seed: (f: unknown) => void } }).mountHarness.seed({
        id: 'f',
        canvasId: 'c',
        name: 'Home',
        x: 0,
        y: 0,
        width: 390,
        height: 844,
        html,
        createdAt: 0,
        updatedAt: 0,
        updatedBy: 'u',
      })
    }, mountMarkerHtml(url))
    await page.waitForFunction(() =>
      (
        window as unknown as {
          mountHarness: { ready: () => boolean }
        }
      ).mountHarness.ready(),
    )
    await sync([checkpoint]) // drain the queued readiness replay
    expect((await run({ frameId: 'f', url })).source.content).toBe(afterEviction.content)
  })
})
