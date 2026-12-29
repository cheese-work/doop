import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { pagePerTest, fixtureUrl } from './browser'
import { findBrowserPath } from '../server/screenshot'
import { MAX_LIVE_MOUNTS } from '../src/lib/frameCulling'
import { mountMarkerHtml } from '../shared/mountApps'
import type { ComposeCommand } from '../shared/composeAgent'

describe.skipIf(!findBrowserPath())('agent Compose transport in Chromium', () => {
  const pages = pagePerTest()
  it('wakes an unselected saved picture at 90% via WebSocket and reads, edits and undoes the source', async () => {
    const page = await pages.open()
    const html = readFileSync('tests/fixtures/neutralMountPage.html', 'utf8').replace(
      "type: 'mount:source',",
      "type: 'mount:source', reqId: m.reqId,",
    )
    const saved = await sharp({ create: { width: 390, height: 844, channels: 4, background: 'blue' } })
      .png()
      .toBuffer()
    let lateMetadata = false
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const path = new URL(request.url()).pathname
      if (path.startsWith('/api/mounts/apps/compose/main/')) {
        if (lateMetadata && path.endsWith('meta.json'))
          await page.waitForFunction(() =>
            (window as unknown as { mountHarness: { ready: () => boolean } }).mountHarness.ready(),
          )
        await request.respond({
          status: 200,
          contentType: path.endsWith('meta.json') ? 'application/json' : 'text/html',
          body: path.endsWith('meta.json') ? JSON.stringify({ buildId: 'b1' }) : html,
        })
      } else if (path.endsWith('/mount-picture') && request.method() === 'GET')
        await request.respond({ status: 200, contentType: 'image/png', body: saved })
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
    await page.waitForFunction(() => [...document.images].some((img) => img.naturalWidth === 390))
    expect(await page.$('[data-testid="neutral-extension-mount"]')).toBeNull()
    const view = () =>
      page.evaluate(() => (window as unknown as { mountHarness: { view: () => unknown } }).mountHarness.view())
    expect(await view()).toEqual({ selectedIds: [], zoom: 0.9 })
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
    expect(await view()).toEqual({ selectedIds: [], zoom: 0.9 })
    await page.waitForFunction(() => !document.querySelector('[data-testid="neutral-extension-mount"]'))
    await expect(run({ frameId: 'f', url: url.replace('Home', 'Other') })).rejects.toThrow('Open the page')
    expect(await page.$('[data-testid="neutral-extension-mount"]')).toBeNull()
    const after = await run({
      frameId: 'f',
      url,
      filePath: before.source.filePath,
      content: before.source.content + 'new',
      baseSha256: before.source.sha256,
    })
    expect(after.source.content).toBe(before.source.content + 'new')
    await page.waitForFunction(
      () =>
        !document.querySelector('[data-testid="neutral-extension-mount"]') &&
        [...document.images].some((img) => img.src.startsWith('blob:') && img.naturalWidth === 1),
    )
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
    lateMetadata = true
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
    await page.waitForFunction(() => [...document.images].some((img) => img.naturalWidth === 390))
    expect(await page.$('[data-testid="neutral-extension-mount"]')).toBeNull()
    expect((await run({ frameId: 'f', url })).source.content).toBe(afterEviction.content)
  })

  it('replies to six simultaneous cold Compose requests within the live page budget', async () => {
    const page = await pages.open()
    const html = readFileSync('tests/fixtures/neutralMountPage.html', 'utf8').replace(
      "type: 'mount:source',",
      "type: 'mount:source', reqId: m.reqId,",
    )
    const saved = await sharp({ create: { width: 390, height: 844, channels: 4, background: 'blue' } })
      .png()
      .toBuffer()
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const path = new URL(request.url()).pathname
      if (path === '/api/mounts/apps/compose/main/meta.json')
        await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ buildId: 'b1' }) })
      else if (path === '/api/mounts/apps/compose/main/')
        await request.respond({ status: 200, contentType: 'text/html', body: html })
      else if (path.endsWith('/mount-picture') && request.method() === 'GET')
        await request.respond({ status: 200, contentType: 'image/png', body: saved })
      else if (path.endsWith('/mount-picture')) await request.respond({ status: 404 })
      else await request.continue()
    })
    await page.goto(fixtureUrl('composeAgent.html'))
    await page.waitForFunction(() => 'mountHarness' in window)
    const commands = Array.from({ length: 6 }, (_, i) => ({
      frameId: 'screen-' + i,
      url: '/api/mounts/apps/compose/main/?screen=Screen' + i,
    }))
    const frames = commands.map(({ frameId, url }, i) => ({
      id: frameId,
      canvasId: 'c',
      name: frameId,
      x: (i % 3) * 400,
      y: Math.floor(i / 3) * 850,
      width: 390,
      height: 844,
      html: mountMarkerHtml(url),
      createdAt: 0,
      updatedAt: 0,
      updatedBy: 'u',
    }))
    await page.evaluate((frames) => {
      const { mountHarness } = window as unknown as { mountHarness: { seedMany: (frames: unknown) => void } }
      mountHarness.seedMany(frames)
    }, frames)
    await page.waitForFunction(() => [...document.images].filter((img) => img.naturalWidth === 390).length === 6)
    expect(await page.$('iframe[data-mount-page]')).toBeNull()
    const { peakPages, peakFrames, replies } = await page.evaluate(async (commands) => {
      const { composeTest, mountHarness } = window as unknown as {
        composeTest: (command: ComposeCommand) => Promise<{ png: string }>
        mountHarness: { culled: () => string[] }
      }
      let peakPages = 0
      let peakFrames = 0
      const observer = new MutationObserver(() => {
        peakPages = Math.max(peakPages, document.querySelectorAll('iframe[data-mount-page]').length)
        // The desktop LRU can keep iframe count low while repeatedly evicting frames that are still waking.
        const culled = new Set(mountHarness.culled())
        peakFrames = Math.max(peakFrames, commands.filter(({ frameId }) => !culled.has(frameId)).length)
      })
      observer.observe(document.body, { childList: true, subtree: true })
      try {
        const replies = await Promise.all(
          commands.map((command) =>
            composeTest(command).then(
              ({ png }) => png?.slice(0, 8),
              (error: unknown) => String(error),
            ),
          ),
        )
        return { peakPages, peakFrames, replies }
      } finally {
        observer.disconnect()
      }
    }, commands)
    expect(peakFrames).toBeLessThanOrEqual(MAX_LIVE_MOUNTS)
    expect(peakPages).toBeGreaterThan(0)
    expect(peakPages).toBeLessThanOrEqual(MAX_LIVE_MOUNTS)
    expect(replies).toEqual(commands.map(() => 'iVBORw0K'))
  })
})
