import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { canvasFrame, openCanvasPage, prepareCanvasPage } from './canvasPageFixture'

const external = 'https://external.test'
const loopback = 'http://localhost:7789'
const hosted = 'https://hosted.test'
const changed = 'https://changed.test'
const launch = '/api/mounts/apps/example/main/'
const mountDocument = `<!doctype html><script type="module" src="/app.js"></script>`
const moduleSource = `
  window.drafts = 0
  addEventListener('message', ({data}) => {
    if (data.type === 'host:applySource') window.drafts++
    if (data.type === 'fixture:barrier') parent.postMessage('fixture:barrier', '*')
  })
  localStorage.setItem('mount-fixture', 'ready')
  parent.postMessage({protocol: 'doop-mount/v1', type: 'mount:ready', preview: 'Home'}, '*')
`
const unregisteredDocument = `<!doctype html><script>
  window.drafts = 0
  addEventListener('message', ({data}) => {
    if (data.type === 'host:applySource') window.drafts++
    if (data.type !== 'fixture:barrier') return
    parent.postMessage({protocol: 'doop-mount/v1', type: 'mount:ready', preview: 'Other'}, '*')
    parent.postMessage('fixture:barrier', '*')
  })
</script>`

describe.skipIf(!findBrowserPath())('origin-pinned mounts', () => {
  const pages = pagePerTest()
  it.each([
    ['external HTTPS', external + '/'],
    ['external loopback HTTP', loopback + '/'],
    ['hosted', launch],
  ])('boots %s, then stops exchanging bridge messages after a navigation', async (_name, url) => {
    const page = await pages.open()
    let configReads = 0
    page.on('request', (r) => {
      const requested = new URL(r.url())
      if (requested.pathname === '/api/mount-origin') {
        configReads++
        const body = JSON.stringify({ origin: hosted })
        return void r.respond({ status: configReads === 1 ? 503 : 200, contentType: 'application/json', body })
      }
      if (requested.pathname === launch) return void r.respond({ status: 302, headers: { location: hosted + '/' } })
      if ([external, loopback, hosted].includes(requested.origin)) {
        if (requested.pathname === '/app.js')
          return void r.respond({ status: 200, contentType: 'text/javascript', body: moduleSource })
        return void r.respond({ status: 200, contentType: 'text/html', body: mountDocument })
      }
      if (requested.origin === changed)
        return void r.respond({ status: 200, contentType: 'text/html', body: unregisteredDocument })
    })
    const frame = {
      ...canvasFrame({ id: 'm', name: 'Mount', x: 0, y: 0, width: 300, height: 450 }),
      html: `<!doctype html><meta name="doop-mount" content="${url}">`,
    }
    await openCanvasPage(page, [frame])
    const iframe = await page.waitForSelector('iframe[data-testid="neutral-extension-mount"]')
    const child = await iframe!.contentFrame()
    await page.waitForFunction(() => window.canvasPageHarness.readyMounts().includes('m'), { timeout: 4500 })
    expect(await child!.evaluate(() => localStorage.getItem('mount-fixture'))).toBe('ready')
    expect(await page.evaluate(() => window.canvasPageHarness.sendMountDraft('m'))).toBe(true)
    await child!.waitForFunction('window.drafts === 1')
    await child!.goto(changed + '/')
    const blocked = await page.evaluate(async () => {
      const childWindow = document.querySelector<HTMLIFrameElement>(
        'iframe[data-testid="neutral-extension-mount"]',
      )!.contentWindow!
      const received = new Promise<void>((resolve) => {
        const handler = (event: MessageEvent) => {
          if (event.source !== childWindow || event.data !== 'fixture:barrier') return
          window.removeEventListener('message', handler)
          resolve()
        }
        window.addEventListener('message', handler)
      })
      window.canvasPageHarness.sendMountDraft('m')
      childWindow.postMessage({ type: 'fixture:barrier' }, 'https://changed.test')
      await received
      return window.canvasPageHarness.mountScreen('m') !== 'Other'
    })
    expect(blocked).toBe(true)
    expect(await child!.evaluate('window.drafts')).toBe(0)
  })

  it('asks for the final URL when an external mount redirects to another origin', async () => {
    const page = await pages.open()
    page.on('request', (r) => {
      const requested = new URL(r.url())
      if (requested.origin === external) return void r.respond({ status: 302, headers: { location: changed + '/' } })
      if (requested.origin === changed) {
        if (requested.pathname === '/app.js')
          return void r.respond({ status: 200, contentType: 'text/javascript', body: moduleSource })
        return void r.respond({ status: 200, contentType: 'text/html', body: mountDocument })
      }
    })
    const frame = {
      ...canvasFrame({ id: 'redirect', name: 'Redirect', x: 0, y: 0, width: 300, height: 450 }),
      html: `<!doctype html><meta name="doop-mount" content="${external}/">`,
    }
    await prepareCanvasPage(page)
    await page.goto(fixtureUrl('canvasPage.html'))
    await page.waitForFunction(() => !!window.canvasPageHarness)
    await page.evaluate((mount) => {
      window.canvasPageHarness.setMountLoadLimits(500, 1500)
      window.canvasPageHarness.seed([mount])
    }, frame)
    const iframe = await page.waitForSelector('iframe[data-testid="neutral-extension-mount"]')
    const child = await iframe!.contentFrame()
    await child!.waitForFunction(() => localStorage.getItem('mount-fixture') === 'ready')
    const failure = await page.waitForSelector('[data-mount-loading-failed]')
    expect(await failure!.evaluate((el) => el.textContent)).toContain('use the final URL')
    expect(await page.evaluate(() => window.canvasPageHarness.readyMounts())).not.toContain('redirect')
  })
})
