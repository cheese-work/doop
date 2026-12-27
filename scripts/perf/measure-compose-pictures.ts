/* Run the synthetic RC-898 fixture by default. COMPOSE_BENCH_UPSTREAM and COMPOSE_BENCH_MOUNT
   opt into a published Compose/Wasm build with both picture stores intercepted as empty.
   --cold-boots disables iframe handover for the same build and camera replay.
   --gpu uses Linux Vulkan and samples NVIDIA device memory before opening, while idle, and after closing Chromium. */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { createServer } from 'vite'
import puppeteer, { type Page } from 'puppeteer-core'
import { detectMountUrl, mountMarkerHtml } from '../../shared/mountApps.ts'
import { backgroundFixture } from './background-tab-fixture.ts'

export const BOOT_DELAY_MS = 200
export function assertPictureBudget(
  got: { pictures: number; grey: number; firstPictureMs: number | null; allPicturesMs: number | null },
  warm: boolean,
) {
  if (got.grey || got.pictures !== 44) throw new Error(`pictureless screens: ${got.grey}; pictures: ${got.pictures}/44`)
  if (got.firstPictureMs === null || got.firstPictureMs > (warm ? 2000 : BOOT_DELAY_MS + 3800))
    throw new Error('first picture budget exceeded')
  if (got.allPicturesMs === null || got.allPicturesMs > 44 * (BOOT_DELAY_MS + 1200))
    throw new Error('all pictures budget exceeded')
}
type RealBuild = { mount: string; screens: string[]; coldBoots: boolean }
export async function measurePictures(
  page: Page,
  origin: string,
  warm: boolean,
  options: { hung?: boolean; deadlineMs?: number; real?: RealBuild } = {},
) {
  const real = options.real
  const opening = { x: 60, y: 16, zoom: real ? 0.45 : 0.08 }
  if (real?.coldBoots) await page.evaluateOnNewDocument(() => Reflect.deleteProperty(Element.prototype, 'moveBefore'))
  const telemetry: { kind: string; rows: Record<string, number> }[] = []
  const documentUrls: string[] = []
  const requests = { pictures: 0, uploads: 0, documents: 0 }
  const html = readFileSync('tests/fixtures/neutralMountPage.html', 'utf8')
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  )
  await page.setViewport({ width: 1440, height: 900 })
  await page.setRequestInterception(true)
  page.on('request', async (r) => {
    const p = new URL(r.url()).pathname
    if (p.startsWith('/img/')) await r.respond({ status: 200, contentType: 'image/png', body: png })
    else if (p.endsWith('/mount-picture')) {
      if (r.method() === 'GET') requests.pictures++
      else requests.uploads++
      await r.respond({ status: warm ? 200 : 404, contentType: 'image/png', body: png })
    } else if (p.startsWith('/api/mounts/')) {
      if (r.isNavigationRequest()) {
        requests.documents++
        documentUrls.push(r.url())
        if (!real) await new Promise((resolve) => setTimeout(resolve, BOOT_DELAY_MS))
      }
      if (real && !p.includes('/snapshots/')) return r.continue()
      await r.respond({
        status: p.includes('/snapshots/') ? 404 : 200,
        contentType: p.endsWith('meta.json') ? 'application/json' : 'text/html',
        body: p.endsWith('meta.json')
          ? JSON.stringify({ buildId: 'fixture', sha: 'a'.repeat(40) })
          : options.hung
            ? '<body>Loading preview</body>'
            : html,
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
  // Shared Chromium may inherit a resting pointer: keep hover boots out of this load measurement.
  await page.mouse.move(1439, 899)
  await page.evaluate(() => {
    const times: number[] = [],
      paints: number[] = []
    const starts = new Map<string, number>()
    const pageUse = { peak: 0, switches: 0, capabilities: [] as string[] }
    new MutationObserver(() => {
      pageUse.peak = Math.max(pageUse.peak, document.querySelectorAll('iframe[data-mount-page]').length)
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
      if (e.data?.type === 'mount:firstPaint' && String(e.data.reqId).startsWith('screen-')) pageUse.switches++
      if (e.data?.type === 'mount:ready') {
        if (Array.isArray(e.data.capabilities)) pageUse.capabilities = e.data.capabilities
        const frame = [...document.querySelectorAll<HTMLIFrameElement>('iframe[data-mount-frame]')].find(
          (f) => f.contentWindow === e.source,
        )
        if (frame) times.push(performance.now() - (starts.get(frame.dataset.mountFrame!) ?? performance.now()))
      }
    })
    Object.assign(window, { pictureBoots: times, picturePaints: paints, pageUse })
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
  if (real) {
    frames.splice(
      0,
      frames.length,
      ...real.screens.map((screen, i) => ({
        ...frames[i % frames.length]!,
        id: 'f' + i,
        name: screen,
        x: (i % 9) * 520,
        y: Math.floor(i / 9) * 1040,
        width: 393,
        height: 852,
        html: mountMarkerHtml(`${real.mount}/?screen=${encodeURIComponent(screen)}`),
      })),
    )
  }
  const pictureFrames = frames.filter((f) => detectMountUrl(f.html))
  const visibleIds = pictureFrames
    .filter((f) => {
      const x = f.x * opening.zoom + opening.x
      const y = f.y * opening.zoom + opening.y
      return x < 1440 && x + f.width * opening.zoom > 0 && y < 900 && y + f.height * opening.zoom > 0
    })
    .map((f) => f.id)
  const start = await page.evaluate(
    (frames, opening) => {
      const h = (window as unknown as { mountHarness: { seedMany(f: unknown[]): void; view(v: unknown): void } })
        .mountHarness
      document.querySelector<HTMLElement>('.world')!.style.left = '0px'
      document.querySelector<HTMLElement>('.world')!.style.top = '0px'
      h.view(opening)
      h.seedMany(frames)
      return performance.now()
    },
    frames,
    opening,
  )
  let captured = false
  let maxGrey = 0
  let first: number | null = null
  let all: number | null = null
  let visible: number | null = null
  let counts = { pictures: 0, grey: pictureFrames.length, loading: 0, visible: 0 }
  const deadline = Date.now() + (options.deadlineMs ?? 60_000)
  while (Date.now() < deadline) {
    counts = await page.evaluate((visibleIds) => {
      const pictures = [...document.querySelectorAll<HTMLImageElement>('[data-testid="mount-snapshot"]')].filter(
        (i) => i.complete && i.naturalWidth > 0,
      )
      const surfaces = [...document.querySelectorAll('[data-mount-surface]')]
      const loading = [...document.querySelectorAll('[data-testid="mount-loading"]')].filter(
        (i) => !!i.textContent?.trim(),
      ).length
      return {
        pictures: pictures.length,
        visible: pictures.filter((img) =>
          visibleIds.includes(img.closest<HTMLElement>('[data-mount-surface]')?.dataset.mountSurface ?? ''),
        ).length,
        loading,
        grey: surfaces.filter((s) => {
          const img = s.querySelector<HTMLImageElement>('[data-testid=mount-snapshot]')
          return !img?.complete || !img.naturalWidth
        }).length,
      }
    }, visibleIds)
    maxGrey = Math.max(maxGrey, counts.grey)
    const elapsed = (await page.evaluate(() => performance.now())) - start
    if (process.env.PERF_CAPTURE_DIR && !captured && elapsed > 500) {
      mkdirSync(process.env.PERF_CAPTURE_DIR, { recursive: true })
      await page.screenshot({ path: `${process.env.PERF_CAPTURE_DIR}/${warm ? 'warm' : 'cold'}-1440.png` })
      captured = true
    }
    if (counts.pictures && first === null) first = elapsed
    if (counts.visible === visibleIds.length && visible === null) visible = elapsed
    if (counts.pictures === pictureFrames.length) {
      all = elapsed
      break
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  const loadRequests = { ...requests }
  const bootMs = await page.evaluate(() => (window as unknown as { pictureBoots: number[] }).pictureBoots)
  const gestures = await page.evaluate(async (opening) => {
    const h = (window as unknown as { mountHarness: { view(v: unknown): void } }).mountHarness
    const result: Record<string, { fps: number; maxMs: number }> = {}
    for (const kind of ['pan', 'zoom']) {
      const times: number[] = []
      let last = performance.now()
      for (let i = 0; i < 90; i++) {
        await new Promise<void>((r) =>
          requestAnimationFrame((now) => {
            times.push(now - last)
            last = now
            r()
          }),
        )
        h.view({
          ...opening,
          x: opening.x - (kind === 'pan' ? i : 0),
          zoom: opening.zoom + (kind === 'zoom' ? i / 4000 : 0),
        })
      }
      result[kind] = { fps: (1000 * times.length) / times.reduce((a, b) => a + b, 0), maxMs: Math.max(...times) }
    }
    return result
  }, opening)
  if (process.env.PERF_CAPTURE_DIR) {
    await page.setViewport({ width: 390, height: 844 })
    await page.screenshot({ path: `${process.env.PERF_CAPTURE_DIR}/${warm ? 'warm' : 'cold'}-390.png` })
  }
  if (real) await new Promise((resolve) => setTimeout(resolve, 3_000))
  const idlePages = await page.$$eval('iframe[data-mount-page]', (pages) => pages.length)
  return {
    cache: warm ? 'warm-pictures' : 'cold-pictures',
    firstPictureMs: first,
    maxGrey,
    allPicturesMs: all,
    visiblePicturesMs: visible,
    visibleTarget: visibleIds.length,
    idlePages,
    pageUse: await page.evaluate(() => (window as unknown as { pageUse: unknown }).pageUse),
    ...counts,
    gestures,
    requests: loadRequests,
    documentUrls,
    gestureRequests: { documents: requests.documents - loadRequests.documents },
    telemetry,
    firstFrameMs: await page.evaluate(() => (window as unknown as { picturePaints: number[] }).picturePaints),
    bootMs,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const hardwareGpu = process.argv.includes('--gpu')
  const gpuMemory = () =>
    execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], {
      encoding: 'utf8',
      timeout: 5000,
    })
      .trim()
      .split('\n')
      .map(Number)
  const gpuBeforeMiB = hardwareGpu ? gpuMemory() : null
  const upstream = process.env.COMPOSE_BENCH_UPSTREAM
  const mount = process.env.COMPOSE_BENCH_MOUNT
  if (Boolean(upstream) !== Boolean(mount) || (mount && !mount.startsWith('/api/mounts/')))
    throw new Error('Set COMPOSE_BENCH_UPSTREAM and an /api/mounts/ path in COMPOSE_BENCH_MOUNT together')
  const proxy = upstream
    ? { '/api': { target: upstream, changeOrigin: true, rewrite: (path: string) => path.slice('/api/mounts'.length) } }
    : undefined
  const server = await createServer({ logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, proxy } })
  await server.listen()
  const address = server.httpServer!.address() as { port: number }
  if (hardwareGpu && !mount) throw new Error('--gpu requires a real mount')
  const graphics = hardwareGpu
    ? ['--enable-gpu', '--use-angle=vulkan', '--enable-features=Vulkan']
    : mount
      ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
      : ['--disable-gpu']
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/opt/google/chrome/chrome',
    args: ['--no-sandbox', ...graphics],
  })
  const results = []
  let fixture = '44 synthetic protocol screens, no Wasm/WebGL'
  let renderer: unknown
  let gpuIdleMiB: number[] | null = null
  try {
    const origin = `http://127.0.0.1:${address.port}`
    const meta =
      upstream && mount
        ? await fetch(`${upstream}${mount.slice('/api/mounts'.length)}/meta.json`, {
            signal: AbortSignal.timeout(10_000),
          })
        : null
    if (meta && !meta.ok) throw new Error(`Mount metadata HTTP ${meta.status}`)
    const build = meta ? ((await meta.json()) as { sha: string; screens: string[] }) : null
    if (build && !build.screens.length) throw new Error('No screens in the mount build')
    if (build) fixture = build.sha
    if (hardwareGpu) {
      const session = await browser.target().createCDPSession()
      const { gpu } = await session.send('SystemInfo.getInfo')
      renderer = gpu.auxAttributes?.glRenderer
      if (typeof renderer !== 'string' || !/nvidia/i.test(renderer) || /swiftshader|llvmpipe/i.test(renderer))
        throw new Error(`Chromium did not enable the NVIDIA renderer: ${String(renderer)}`)
    }
    for (const warm of build ? [false] : process.argv.includes('--warm') ? [true] : [false, true]) {
      const page = await browser.newPage()
      try {
        const real =
          build && mount
            ? {
                screens: build.screens,
                mount,
                coldBoots: process.argv.includes('--cold-boots'),
              }
            : undefined
        results.push(await measurePictures(page, origin, warm, { real, deadlineMs: real ? 120_000 : undefined }))
        if (hardwareGpu) gpuIdleMiB = gpuMemory()
      } finally {
        await page.close()
      }
    }
  } finally {
    await browser.close()
    await server.close()
  }
  console.log(
    JSON.stringify(
      {
        fixture,
        coldBoots: process.argv.includes('--cold-boots'),
        gpu: hardwareGpu ? { renderer, beforeMiB: gpuBeforeMiB, idleMiB: gpuIdleMiB, afterMiB: gpuMemory() } : null,
        results,
      },
      null,
      2,
    ),
  )
}
