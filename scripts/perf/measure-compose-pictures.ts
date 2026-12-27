/* RC-898: synthetic mount-protocol fixture, not a Compose/Wasm benchmark. Same runner before and after. */
import { mkdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { createServer } from 'vite'
import puppeteer, { type Page } from 'puppeteer-core'
import { backgroundFixture } from './background-tab-fixture.ts'

export async function measurePictures(page: Page, origin: string, warm: boolean) {
  const telemetry: { kind: string; rows: Record<string, number> }[] = []
  const html = readFileSync('tests/fixtures/neutralMountPage.html', 'utf8')
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  )
  await page.setRequestInterception(true)
  page.on('request', async (r) => {
    const p = new URL(r.url()).pathname
    if (p.startsWith('/img/')) await r.respond({ status: 200, contentType: 'image/png', body: png })
    else if (p.endsWith('/mount-picture'))
      await r.respond({ status: warm ? 200 : 404, contentType: 'image/png', body: png })
    else if (p.startsWith('/api/mounts/')) {
      if (!p.endsWith('meta.json') && !p.includes('/snapshots/'))
        await new Promise((resolve) => setTimeout(resolve, 200))
      await r.respond({
        status: p.includes('/snapshots/') ? 404 : 200,
        contentType: p.endsWith('meta.json') ? 'application/json' : 'text/html',
        body: p.endsWith('meta.json') ? JSON.stringify({ buildId: 'fixture', sha: 'a'.repeat(40) }) : html,
      })
    } else if (p.startsWith('/i/')) await r.respond({ status: 200, contentType: 'image/png', body: png })
    else if (p === '/api/version')
      await r.respond({ status: 200, contentType: 'application/json', body: '{"label":"0.17.0-dev"}' })
    else if (p === '/api/performance') {
      if (r.postData()) telemetry.push(JSON.parse(r.postData()!))
      await r.respond({ status: 204 })
    } else await r.continue()
  })
  await page.goto(origin + '/tests/fixtures/mountPicture.html')
  await page.waitForFunction(() => 'mountHarness' in window)
  await page.evaluate(() => {
    const times: number[] = [],
      paints: number[] = []
    const starts = new Map<string, number>()
    new MutationObserver(() => {
      for (const f of document.querySelectorAll<HTMLIFrameElement>('iframe[data-mount-frame]')) {
        const id = f.dataset.mountFrame!
        if (!starts.has(id)) starts.set(id, performance.now())
      }
    }).observe(document.body, { childList: true, subtree: true })
    document.addEventListener(
      'load',
      (e) => {
        const img = e.target as HTMLImageElement
        if (img.matches?.('[data-testid=mount-snapshot]')) {
          const id = img.closest<HTMLElement>('[data-mount-surface]')?.dataset.mountSurface
          if (id && starts.has(id)) paints.push(performance.now() - starts.get(id)!)
        }
      },
      true,
    )
    window.addEventListener('message', (e) => {
      if (e.data?.type === 'mount:ready') {
        const frame = [...document.querySelectorAll<HTMLIFrameElement>('iframe[data-mount-frame]')].find(
          (f) => f.contentWindow === e.source,
        )
        if (frame) times.push(performance.now() - (starts.get(frame.dataset.mountFrame!) ?? performance.now()))
      }
    })
    Object.assign(window, { pictureBoots: times, picturePaints: paints })
  })
  const frames = backgroundFixture(origin)
    .frames!.filter((f) => f.pageId === 'p1')
    .map(({ pageId: _pageId, ...f }, i) => ({
      ...f,
      id: 'f' + i,
      canvasId: 'c',
      createdAt: 0,
      updatedAt: 0,
      updatedBy: 'u',
    }))
  const start = await page.evaluate((frames) => {
    const h = (window as unknown as { mountHarness: { seedMany(f: unknown[]): void; view(v: unknown): void } })
      .mountHarness
    h.view({ x: -250, y: -60, zoom: 0.08 })
    h.seedMany(frames)
    return performance.now()
  }, frames)
  let captured = false
  let maxGrey = 0
  let first: number | null = null
  let all: number | null = null
  let counts = { pictures: 0, grey: 44, loading: 0 }
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    counts = await page.evaluate(() => {
      const pictures = [...document.querySelectorAll<HTMLImageElement>('[data-testid="mount-snapshot"]')].filter(
        (i) => i.complete && i.naturalWidth > 0,
      ).length
      const loading = [...document.querySelectorAll('[data-testid="mount-loading"]')].filter(
        (i) => !!i.textContent?.trim(),
      ).length
      return {
        pictures,
        loading,
        grey: [...document.querySelectorAll('[data-mount-surface]')].filter(
          (s) =>
            !s.querySelector('img[data-testid=mount-snapshot]') &&
            !s.textContent?.trim() &&
            ![...s.querySelectorAll('iframe')].some((i) => getComputedStyle(i).visibility !== 'hidden'),
        ).length,
      }
    })
    maxGrey = Math.max(maxGrey, counts.grey)
    const elapsed = (await page.evaluate(() => performance.now())) - start
    if (process.env.PERF_CAPTURE_DIR && !captured && elapsed > 500) {
      mkdirSync(process.env.PERF_CAPTURE_DIR, { recursive: true })
      await page.screenshot({ path: `${process.env.PERF_CAPTURE_DIR}/${warm ? 'warm' : 'cold'}-1440.png` })
      captured = true
    }
    if (counts.pictures && first === null) first = elapsed
    if (counts.pictures === 44) {
      all = elapsed
      break
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  const gestures = await page.evaluate(async () => {
    const h = (window as unknown as { mountHarness: { view(v: unknown): void } }).mountHarness
    const result: Record<string, { fps: number; maxMs: number }> = {}
    for (const kind of ['pan', 'zoom']) {
      const times: number[] = [],
        paints: number[] = []
      const starts = new Map<string, number>()
      new MutationObserver(() => {
        for (const f of document.querySelectorAll<HTMLIFrameElement>('iframe[data-mount-frame]')) {
          const id = f.dataset.mountFrame!
          if (!starts.has(id)) starts.set(id, performance.now())
        }
      }).observe(document.body, { childList: true, subtree: true })
      document.addEventListener(
        'load',
        (e) => {
          const img = e.target as HTMLImageElement
          if (img.matches?.('[data-testid=mount-snapshot]')) {
            const id = img.closest<HTMLElement>('[data-mount-surface]')?.dataset.mountSurface
            if (id && starts.has(id)) paints.push(performance.now() - starts.get(id)!)
          }
        },
        true,
      )
      let last = performance.now()
      for (let i = 0; i < 90; i++) {
        await new Promise<void>((r) =>
          requestAnimationFrame((now) => {
            times.push(now - last)
            last = now
            r()
          }),
        )
        h.view({ x: -290 + (kind === 'pan' ? i : 0), y: -70, zoom: kind === 'zoom' ? 0.11 + i / 2000 : 0.11 })
      }
      result[kind] = { fps: (1000 * times.length) / times.reduce((a, b) => a + b, 0), maxMs: Math.max(...times) }
    }
    return result
  })
  if (process.env.PERF_CAPTURE_DIR) {
    await page.setViewport({ width: 390, height: 844 })
    await page.screenshot({ path: `${process.env.PERF_CAPTURE_DIR}/${warm ? 'warm' : 'cold'}-390.png` })
  }
  return {
    cache: warm ? 'warm-pictures' : 'cold-pictures',
    firstPictureMs: first,
    maxGrey,
    allPicturesMs: all,
    ...counts,
    gestures,
    telemetry,
    firstFrameMs: await page.evaluate(() => (window as unknown as { picturePaints: number[] }).picturePaints),
    bootMs: await page.evaluate(() => (window as unknown as { pictureBoots: number[] }).pictureBoots),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await createServer({ logLevel: 'error', server: { port: 0, host: '127.0.0.1' } })
  await server.listen()
  const address = server.httpServer!.address() as { port: number }
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/opt/google/chrome/chrome',
    args: ['--no-sandbox', '--disable-gpu'],
  })
  try {
    const results = []
    for (const warm of [false, true]) {
      const page = await browser.newPage()
      await page.setViewport({ width: 1440, height: 900 })
      try {
        results.push(await measurePictures(page, `http://127.0.0.1:${address.port}`, warm))
      } finally {
        await page.close()
      }
    }
    console.log(JSON.stringify({ fixture: '44 synthetic protocol screens, no Wasm/WebGL', results }, null, 2))
  } finally {
    await browser.close()
    await server.close()
  }
}
