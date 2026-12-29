import { expect, it, describe } from 'vitest'
import sharp from 'sharp'
import { readFileSync } from 'node:fs'
import { fixtureUrl, pagePerTest } from './browser'
import { findBrowserPath } from '../server/screenshot'
import { mountMarkerHtml } from '../shared/mountApps'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe.skipIf(!findBrowserPath())('durable mount picture', () => {
  const pages = pagePerTest()
  it.each([false, true])('waits for both view-only preview lookups to settle (published=%s)', async (published) => {
    const page = await pages.open()
    const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: 'red' } })
      .png()
      .toBuffer()
    const durable = deferred()
    const snapshot = deferred()
    const durableStarted = deferred()
    const snapshotStarted = deferred()
    const isDurable = (url: string) => new URL(url).pathname === '/api/frames/f/mount-picture'
    const isSnapshot = (url: string) => new URL(url).pathname.endsWith('/snapshots/Home.png')
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      if (isDurable(request.url())) {
        durableStarted.resolve()
        await durable.promise
        await request.respond({ status: 404 })
      } else if (isSnapshot(request.url())) {
        snapshotStarted.resolve()
        await snapshot.promise
        await request.respond(published ? { status: 200, contentType: 'image/png', body: png } : { status: 404 })
      } else if (new URL(request.url()).pathname.startsWith('/api/mounts/apps/banner/main/')) {
        await request.respond({ status: 404 })
      } else await request.continue()
    })
    await page.goto(fixtureUrl('mountPicture.html'))
    await page.waitForFunction(() => 'mountHarness' in window)
    await page.setViewport(published ? { width: 1440, height: 900 } : { width: 390, height: 844 })
    await page.evaluate((html) => {
      const harness = (
        window as unknown as {
          mountHarness: { seedMany: (frames: unknown[], role: string) => void; view: (viewport: unknown) => void }
        }
      ).mountHarness
      harness.view({ x: 0, y: 0, zoom: 0.16 })
      harness.seedMany(
        [
          {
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
          },
        ],
        'view',
      )
    }, mountMarkerHtml('/api/mounts/apps/banner/main/?screen=Home'))
    try {
      await Promise.all([durableStarted.promise, snapshotStarted.promise])
      expect(await page.$eval('output', (banner) => banner.textContent)).toBe('0/1 previews available.')

      // Settle opposite paths first to prove either outstanding lookup suppresses the hint.
      const firstDone = page.waitForResponse((response) =>
        published ? isDurable(response.url()) : isSnapshot(response.url()),
      )
      if (published) durable.resolve()
      else snapshot.resolve()
      await firstDone
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      )
      expect(await page.$eval('output', (banner) => banner.textContent)).toBe('0/1 previews available.')

      durable.resolve()
      snapshot.resolve()
      await page.waitForFunction(
        (text) => document.querySelector('output')?.textContent === text,
        {},
        published ? '1/1 previews available.' : '0/1 previews available. Waiting for an editor.',
      )
    } finally {
      durable.resolve()
      snapshot.resolve()
    }
  })

  it.each([false, true])(
    'shows stale pictures, refreshes them, and rejects a late stale response (late=%s)',
    async (late) => {
      const page = await pages.open()
      const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: 'red' } })
        .png()
        .toBuffer()
      let release: (() => void) | undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      await page.setRequestInterception(true)
      page.on('request', async (r) => {
        const p = new URL(r.url()).pathname
        if (p.endsWith('/mount-picture')) {
          if (r.method() === 'POST') {
            await r.respond({ status: 200, body: '{}' })
            return
          }
          if (late) await gate
          await r.respond({
            status: 200,
            contentType: 'image/png',
            headers: { 'X-Doop-Picture-Stale': '1' },
            body: png,
          })
        } else if (p.startsWith('/api/mounts/apps/stale/main/')) {
          const meta = p.endsWith('meta.json')
          if (!meta) await new Promise((resolve) => setTimeout(resolve, 300))
          await r.respond({
            status: 200,
            contentType: meta ? 'application/json' : 'text/html',
            body: meta
              ? JSON.stringify({ buildId: 'b2' })
              : readFileSync('tests/fixtures/neutralMountPage.html', 'utf8'),
          })
        } else await r.continue()
      })
      await page.goto(fixtureUrl('mountPicture.html'))
      await page.waitForFunction(() => 'mountHarness' in window)
      await page.evaluate(
        (html) => {
          const h = (window as unknown as { mountHarness: { seed(f: unknown): void; focus(): void } }).mountHarness
          h.seed({
            id: 'f',
            canvasId: 'c',
            name: 'Sample',
            x: 0,
            y: 0,
            width: 390,
            height: 844,
            html,
            createdAt: 0,
            updatedAt: 0,
            updatedBy: 'u',
          })
          if (html.includes('late=1')) h.focus()
        },
        mountMarkerHtml('/api/mounts/apps/stale/main/?screen=Home' + (late ? '&late=1' : '')),
      )
      const staleBadge = '[data-mount-preview-word]'
      if (!late)
        await page.waitForFunction(
          (selector) => document.querySelector(selector)?.textContent === 'Stale',
          {},
          staleBadge,
        )
      await page.waitForSelector('iframe[data-mount-frame="f"]')
      if (late) {
        await page.waitForSelector('[data-testid="mount-snapshot"]')
        release!()
      }
      await page.waitForFunction(
        (selector) =>
          !!document.querySelector('[data-testid="mount-snapshot"]') &&
          document.querySelector('output')?.textContent === '1/1 previews available.' &&
          document.querySelector(selector)?.textContent !== 'Stale',
        {},
        staleBadge,
      )
    },
  )

  it('uses one published preview response and falls back without the newer AbortSignal methods', async () => {
    const page = await pages.open()
    await page.evaluateOnNewDocument(() => {
      Reflect.deleteProperty(AbortSignal, 'any')
      Reflect.deleteProperty(AbortSignal, 'timeout')
    })
    await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 2 })
    const png = await sharp({ create: { width: 780, height: 1688, channels: 3, background: 'blue' } })
      .png()
      .toBuffer()
    const webp = await sharp(png).resize(390).webp().toBuffer()
    const hash = 'a'.repeat(64)
    const host = '/api/mounts/apps/published/main/'
    const requested: string[] = []
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const path = new URL(request.url()).pathname
      if (!path.startsWith(host) && !path.endsWith('/mount-picture')) return request.continue()
      requested.push(path)
      if (path === host + 'meta.json')
        return request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ buildId: 'b1', snapshotPreviews: { Home: hash, Missing: 'b'.repeat(64) } }),
        })
      if (path === host + 'snapshots/' + hash + '.webp')
        return request.respond({ status: 200, contentType: 'image/webp', body: webp })
      if (path === host + 'snapshots/Missing.png' || path === host + 'snapshots/Home.png')
        return request.respond({ status: 200, contentType: 'image/png', body: png })
      return request.respond({ status: 404 })
    })
    await page.goto(fixtureUrl('mountPicture.html'))
    await page.waitForFunction(() => 'mountHarness' in window)
    await page.evaluate(
      (html) => {
        const h = (window as unknown as { mountHarness: { seedMany(f: unknown[]): void; view(v: unknown): void } })
          .mountHarness
        h.view({ x: 0, y: 0, zoom: 0.25 })
        h.seedMany(
          html.map((marker, i) => ({
            id: 'f' + i,
            canvasId: 'c',
            name: 'Screen',
            x: i * 450,
            y: 0,
            width: 390,
            height: 844,
            html: marker,
            createdAt: 0,
            updatedAt: 0,
            updatedBy: 'u',
          })),
        )
      },
      ['Home', 'Missing'].map((screen) => mountMarkerHtml(host + '?screen=' + screen)),
    )
    await page.waitForFunction(() => {
      const image = (id: string) =>
        document.querySelector<HTMLImageElement>(`[data-mount-surface="${id}"] img[data-testid=mount-snapshot]`)
      return image('f0')?.naturalWidth === 390 && image('f1')?.naturalWidth === 780
    })
    expect(requested.filter((path) => path.endsWith('/meta.json'))).toHaveLength(1)
    expect(requested.filter((path) => path.endsWith(hash + '.webp'))).toHaveLength(1)
    expect(requested).not.toContain(host + 'snapshots/Home.png')
    expect(requested).not.toContain('/api/frames/f0/mount-picture')
    await page.evaluate(async () => {
      const h = (window as unknown as { mountHarness: { cull(id: string): Promise<void>; view(v: unknown): void } })
        .mountHarness
      await h.cull('f0')
      h.view({ x: 0, y: 0, zoom: 1 })
    })
    await expect
      .poll(
        () =>
          page.$eval('[data-mount-surface="f0"]', (surface) => ({
            live: !!surface.querySelector('iframe'),
            pictureWidths: [...surface.querySelectorAll('img')]
              .filter((image) => image.complete)
              .map((image) => image.naturalWidth),
            drawnWidth: Math.round(surface.getBoundingClientRect().width * devicePixelRatio),
          })),
        { timeout: 2000 },
      )
      .toEqual({ live: false, pictureWidths: [390, 780], drawnWidth: 780 })
  })

  it('uploads the first ready capture with the meta baseline from an empty store', async () => {
    const page = await pages.open()
    const uploads: { buildId: string; png: string }[] = []
    const html = readFileSync('tests/fixtures/neutralMountPage.html', 'utf8')
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const url = new URL(request.url())
      if (url.pathname === '/api/frames/f/mount-picture') {
        if (request.method() === 'POST') {
          uploads.push(JSON.parse(request.postData()!))
          await request.respond({ status: 200, contentType: 'application/json', body: '{}' })
        } else await request.respond({ status: 404 })
      } else if (url.pathname.startsWith('/api/mounts/apps/upload/main/')) {
        await request.respond({
          status: 200,
          contentType: url.pathname.endsWith('meta.json') ? 'application/json' : 'text/html',
          body: url.pathname.endsWith('meta.json') ? JSON.stringify({ buildId: 'b1' }) : html,
        })
      } else await request.continue()
    })
    await page.goto(fixtureUrl('mountPicture.html'))
    await page.waitForFunction(() => 'mountHarness' in window)
    await page.evaluate((html) => {
      const h = (window as unknown as { mountHarness: { seed: (f: unknown) => void } }).mountHarness
      h.seed({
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
    }, mountMarkerHtml('/api/mounts/apps/upload/main/?screen=Home'))
    await page.waitForSelector('[data-testid="mount-snapshot"]')
    await expect.poll(() => uploads.length, { timeout: 4000 }).toBe(1)
    expect(uploads[0]?.buildId).toBe('b1')
    expect(uploads[0]?.png.length).toBeGreaterThan(0)
    expect(
      await page.evaluate(() =>
        (window as unknown as { mountHarness: { build: () => string | null } }).mountHarness.build(),
      ),
    ).toBeNull()
  })

  it('keeps the first capture across a pan and a later capture, retrying after a failed upload', async () => {
    const page = await pages.open()
    const first = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
    const later = (
      await sharp({ create: { width: 8, height: 8, channels: 4, background: 'red' } })
        .png()
        .toBuffer()
    ).toString('base64')
    const html = readFileSync('tests/fixtures/neutralMountPage.html', 'utf8').replace(
      "png: '" + first + "'",
      "png: window.laterPng || '" + first + "'",
    )
    const uploads: { png: string }[] = []
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const url = new URL(request.url())
      if (url.pathname === '/api/frames/f/mount-picture') {
        if (request.method() === 'POST') {
          uploads.push(JSON.parse(request.postData()!))
          await request.respond({
            status: uploads.length === 1 ? 503 : 200,
            contentType: 'application/json',
            body: '{}',
          })
        } else await request.respond({ status: 404 })
      } else if (url.pathname.startsWith('/api/mounts/apps/first/main/')) {
        await request.respond({
          status: 200,
          contentType: url.pathname.endsWith('meta.json') ? 'application/json' : 'text/html',
          body: url.pathname.endsWith('meta.json') ? JSON.stringify({ buildId: 'b1' }) : html,
        })
      } else await request.continue()
    })
    await page.goto(fixtureUrl('mountPicture.html'))
    await page.waitForFunction(() => 'mountHarness' in window)
    await page.evaluate((html) => {
      const h = (window as unknown as { mountHarness: { seed: (f: unknown) => void; focus: () => void } }).mountHarness
      h.seed({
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
      h.focus()
    }, mountMarkerHtml('/api/mounts/apps/first/main/?screen=Home'))
    await page.waitForSelector('[data-testid="mount-snapshot"]')
    await page.evaluate((later) => {
      const h = (window as unknown as { mountHarness: { pan: (x: number) => void; capture: () => void } }).mountHarness
      const iframe = document.querySelector<HTMLIFrameElement>('[data-testid="neutral-extension-mount"]')
      if (!iframe?.contentWindow) throw new Error('the later capture requires a live page')
      if (iframe.contentWindow) (iframe.contentWindow as Window & { laterPng: string }).laterPng = later
      h.pan(20)
      h.capture()
    }, later)
    await page.waitForFunction(() =>
      [...document.images].some((i) => i.src.startsWith('blob:') && i.naturalWidth === 8),
    )
    await expect.poll(() => uploads.length, { timeout: 6000 }).toBe(2)
    expect(uploads.map((u) => u.png)).toEqual([first, first])
  })

  it('ignores mount tree patches during a pan and boots the next frame only after settling', async () => {
    const page = await pages.open()
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const path = new URL(request.url()).pathname
      if (path.startsWith('/api/mounts/apps/pan/main/'))
        await request.respond({
          status: 200,
          contentType: path.endsWith('meta.json') ? 'application/json' : 'text/html',
          body: path.endsWith('meta.json')
            ? JSON.stringify({ buildId: 'b1' })
            : readFileSync('tests/fixtures/neutralMountPage.html', 'utf8'),
        })
      else if (path.startsWith('/api/')) await request.respond({ status: 404 })
      else await request.continue()
    })
    await page.goto(fixtureUrl('mountPicture.html'))
    await page.waitForFunction(() => 'mountHarness' in window)
    await page.evaluate((html) => {
      const h = (window as unknown as { mountHarness: { seedMany: (f: unknown[]) => void } }).mountHarness
      h.seedMany(
        ['f', 'b', 'c'].map((id, i) => ({
          id,
          canvasId: 'c',
          name: id,
          x: i * 3000,
          y: 0,
          width: 390,
          height: 844,
          html,
          createdAt: 0,
          updatedAt: 0,
          updatedBy: 'u',
        })),
      )
    }, mountMarkerHtml('/api/mounts/apps/pan/main/?screen=Home&nosnap=1'))
    await page.waitForSelector('[data-testid="neutral-extension-mount"]')
    const culled = await page.evaluate(async () => {
      const h = (
        window as unknown as { mountHarness: { pan: (x: number) => void; patch: () => void; culled: () => string[] } }
      ).mountHarness
      h.pan(-3000)
      h.pan(-6000)
      h.patch()
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      return h.culled()
    })
    expect(culled).toContain('c')
    await page.waitForFunction(
      () => !(window as unknown as { mountHarness: { culled: () => string[] } }).mountHarness.culled().includes('c'),
    )
  })

  it.each(['known', 'late', 'reopen', 'return'])(
    'keeps capture identity across %s metadata and canvas changes',
    async (mode) => {
      const page = await pages.open()
      let build = 'b1'
      let releaseMeta: (() => void) | undefined
      const metaGate = new Promise<void>((resolve) => {
        releaseMeta = resolve
      })
      const uploads: { buildId: string; frame: string }[] = []
      await page.setRequestInterception(true)
      page.on('request', async (request) => {
        const url = new URL(request.url())
        if (url.pathname.endsWith('/mount-picture')) {
          if (request.method() === 'POST') {
            uploads.push({ ...JSON.parse(request.postData()!), frame: url.pathname.split('/')[3] })
            await request.respond({ status: 200, contentType: 'application/json', body: '{}' })
          } else await request.respond({ status: 404 })
        } else if (url.pathname.startsWith('/api/mounts/apps/race/main/')) {
          const firstBuild = build
          if (url.pathname.endsWith('meta.json') && mode === 'late' && build === 'b1') await metaGate
          await request.respond({
            status: 200,
            contentType: url.pathname.endsWith('meta.json') ? 'application/json' : 'text/html',
            body: url.pathname.endsWith('meta.json')
              ? JSON.stringify({ buildId: firstBuild })
              : readFileSync('tests/fixtures/neutralMountPage.html', 'utf8'),
          })
        } else await request.continue()
      })
      await page.goto(fixtureUrl('mountPicture.html'))
      await page.waitForFunction(() => 'mountHarness' in window)
      const frame = {
        id: 'f',
        canvasId: 'c',
        name: 'B',
        x: 0,
        y: 0,
        width: 390,
        height: 844,
        html: mountMarkerHtml('/api/mounts/apps/race/main/?screen=B'),
        createdAt: 0,
        updatedAt: 0,
        updatedBy: 'u',
      }
      await page.evaluate((frame) => {
        const h = (
          window as unknown as {
            mountHarness: { seed: (f: unknown) => void; tool: (t: string) => void; focus: () => void }
          }
        ).mountHarness
        h.tool('hand')
        h.seed(frame)
        h.focus()
      }, frame)
      await page.waitForSelector('[data-testid="mount-snapshot"]')
      releaseMeta!()
      await page.waitForFunction(() =>
        (window as unknown as { mountHarness: { readBuild: () => string[] } }).mountHarness.readBuild().includes('b1'),
      )
      await page.evaluate(() => (window as unknown as { mountHarness: { unfocus: () => void } }).mountHarness.unfocus())
      if (mode === 'return') {
        await page.evaluate(async () => {
          const h = (window as unknown as { mountHarness: { leave: () => void; clear: () => void } }).mountHarness
          h.leave()
          h.clear()
          await new Promise((resolve) => setTimeout(resolve, 1500))
        })
        expect(uploads).toHaveLength(0)
      } else {
        // Release B through FrameStack's culling prop, including the parked page.
        await page.evaluate(() =>
          (window as unknown as { mountHarness: { cull: (id: string) => Promise<void> } }).mountHarness.cull('f'),
        )
        await page.waitForFunction(() => !document.querySelector('iframe[data-mount-frame="f"]'))
        build = 'b2'
        await page.evaluate(
          (frame) =>
            (window as unknown as { mountHarness: { seedMany: (f: unknown[]) => void } }).mountHarness.seedMany([
              frame,
              { ...frame, id: 'a', html: frame.html.replace('screen=B', 'screen=A') },
            ]),
          frame,
        )
        await page.waitForFunction(() =>
          (window as unknown as { mountHarness: { readBuild: () => string[] } }).mountHarness
            .readBuild()
            .includes('b2'),
        )
        await page.evaluate(() =>
          (window as unknown as { mountHarness: { tool: (t: string) => void } }).mountHarness.tool('select'),
        )
        await expect.poll(() => uploads.filter((u) => u.frame === 'a').length, { timeout: 5000 }).toBe(1)
        if (mode !== 'reopen') expect(uploads.filter((u) => u.frame === 'f')).toEqual([])
      }
      const beforeReopen = uploads.filter((u) => u.frame === 'f').length
      await page.evaluate(async (frame) => {
        const h = (
          window as unknown as {
            mountHarness: {
              leave: () => void
              clear: () => void
              seed: (f: unknown) => void
              tool: (t: string) => void
            }
          }
        ).mountHarness
        h.leave()
        h.clear()
        await new Promise((resolve) => setTimeout(resolve, 100))
        h.tool('select')
        h.seed(frame)
      }, frame)
      await expect.poll(() => uploads.filter((u) => u.frame === 'f').length, { timeout: 5000 }).toBe(beforeReopen + 1)
      expect(
        uploads
          .filter((u) => u.frame === 'f')
          .slice(beforeReopen)
          .map((u) => u.buildId),
      ).toEqual([build])
    },
  )

  it('shows a saved image without starting a live page on a fresh canvas visit', async () => {
    const png = await sharp({ create: { width: 390, height: 844, channels: 4, background: 'blue' } })
      .png()
      .toBuffer()
    const page = await pages.open()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    let pictures = 0
    let liveRequests = 0
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      if (request.url().includes('/api/frames/f/mount-picture')) {
        pictures++
        await request.respond({ status: 200, contentType: 'image/png', body: png })
      } else if (request.url().includes('/api/mounts/apps/saved/main/')) {
        if (request.isNavigationRequest()) liveRequests++
        await request.respond({ status: 404 })
      } else await request.continue()
    })
    await page.goto(fixtureUrl('mountPicture.html'))
    await page.waitForFunction(() => 'mountHarness' in window)
    await page.evaluate((html) => {
      const harness = (window as unknown as { mountHarness: { seed: (frame: unknown) => void } }).mountHarness
      harness.seed({
        id: 'f',
        canvasId: 'c',
        name: 'Saved',
        x: 0,
        y: 0,
        width: 390,
        height: 844,
        html,
        createdAt: 0,
        updatedAt: 0,
        updatedBy: 'u',
      })
    }, mountMarkerHtml('/api/mounts/apps/saved/main/?screen=Home'))
    await page
      .waitForFunction(() =>
        [...document.images].some((img) => img.src.startsWith('blob:') && img.complete && img.naturalWidth === 390),
      )
      .catch(async (e: unknown) => {
        throw new Error(
          JSON.stringify({
            error: String(e),
            errors,
            pictures,
            liveRequests,
            images: await page.evaluate(() => [...document.images].map((i) => ({ src: i.src, width: i.naturalWidth }))),
          }),
        )
      })
    expect(errors, JSON.stringify({ errors, pictures, liveRequests })).toEqual([])
    expect(await page.$('[data-testid="neutral-extension-mount"]')).toBeNull()
    expect(liveRequests).toBe(0)
  })
})
