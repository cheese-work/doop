import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, describe } from 'vitest'
import type { Frame, Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest, serveBuilt, type BuiltServer } from './browser'
import { freePort, startServer, type Server } from './harness'

/**
 * RC-199 real path: the real canvas page, server and Inspector against a live Compose sandbox mount that serves Code drafts.
 * From D7's Code tab an editor changes its Day(...) entry and Applies: the mount's pixels and D7's Design height change and
 * typed edits apply by themselves (RC-436) and the status reads Applied; an edit that needs a build is refused with the mount's reason; a render failure after Apply (the
 * mount's frames held) shows RENDER_FAILED with code, Design value and pixels at the last good state, and the same Apply then
 * succeeds; Reset brings the original pixels back; then the same Apply and Reset from the phone's Inspector sheet. Runs when `DOOP_CODE_DRAFT_UPSTREAM_URL` points at
 * that mount upstream (skipped in CI, like `mountRealComposeBrowser.test.ts`); `DOOP_CODE_DRAFT_MOUNT` names its mount path
 * and `DOOP_CODE_DRAFT_OUT` keeps the 1440 and 390 captures.
 */
const UPSTREAM = process.env.DOOP_CODE_DRAFT_UPSTREAM_URL?.trim()
const MOUNT = process.env.DOOP_CODE_DRAFT_MOUNT?.trim() || '/api/mounts/apps/sandbox/rc199-proof/?screen=DailyCheckin'
const OUT = process.env.DOOP_CODE_DRAFT_OUT?.trim()
const D7 = 'DailyCheckin.D7'
const D7_ARGS = 'badge = "x7", gold = true, ring = true'

describe.skipIf(!UPSTREAM || !findBrowserPath())('RC-199 Code drafts through the real Inspector', () => {
  let web: BuiltServer
  let server: Server
  const pages = pagePerTest()
  let page: Page
  let origin: string
  let frameId = ''

  beforeAll(async () => {
    const port = await freePort()
    web = await serveBuilt({
      '/api': { target: `http://localhost:${port}` },
      '/ws': { target: `ws://localhost:${port}`, ws: true },
    })
    origin = web.origin
    server = await startServer({ PORT: String(port), BETTER_AUTH_URL: origin, MOUNT_UPSTREAM_URL: UPSTREAM! })
  }, 60_000)
  afterAll(async () => {
    await web?.close()
    await server?.stop()
  })

  const save = async (name: string) => {
    if (!OUT) return
    mkdirSync(OUT, { recursive: true })
    writeFileSync(join(OUT, name), await page.screenshot())
  }
  /** The mount's own pixels: the iframe alone, with the editor chrome and canvas overlays over it hidden for the capture. */
  const mountShot = async () => {
    const frame = `iframe[data-mount-frame="${frameId}"]`
    const box = await (await page.$(frame))!.boundingBox()
    const style = await page.addStyleTag({
      content: `body * { visibility: hidden !important } ${frame} { visibility: visible !important }`,
    })
    const png = Buffer.from(await page.screenshot({ clip: box! }))
    await style.evaluate((el) => el.remove())
    return png
  }
  const testid = (id: string) => `[data-testid="${id}"]`
  const status = () => page.$eval(testid('mount-source-status'), (el) => el.textContent ?? '')
  const heightDp = () =>
    page.$eval(
      testid('mount-prop-heightDp'),
      (el) => (el.matches('input') ? el : el.querySelector('input'))?.value ?? '',
    )
  /** Replaces `from` with `to` in the Code editor by selecting it and typing, as a person does. */
  const retype = async (from: string, to: string) => {
    await page.$eval(
      testid('mount-source-editor'),
      (el, f) => {
        const area = el as HTMLTextAreaElement
        const at = area.value.indexOf(f)
        if (at < 0) throw new Error(`'${f}' is not in the editor`)
        area.focus()
        area.setSelectionRange(at, at + f.length)
      },
      from,
    )
    await page.keyboard.type(to)
  }
  /* typed text sends itself (RC-436): wait until the mount has answered for what the editor now holds */
  const settled = () =>
    page.waitForFunction(
      (sel, tab) => {
        const status = document.querySelector(sel)?.getAttribute('data-status')
        return status === 'error' || (status === 'applied' && !document.querySelector(tab)?.hasAttribute('data-dirty'))
      },
      {},
      testid('mount-source-status'),
      testid('mount-tab-code'),
    )
  /* the button is there only for a retry */
  const apply = async () => {
    await page.click(testid('mount-source-apply'))
    await settled()
  }

  /** Holds (or releases and runs) the mount page's animation frames, so the frame that would draw an Apply never presents. */
  const holdFrames = (mount: Frame, hold: boolean) =>
    mount.evaluate((on) => {
      const w = window as unknown as { __held?: FrameRequestCallback[]; __raf?: typeof requestAnimationFrame }
      if (on) {
        w.__held = []
        w.__raf = window.requestAnimationFrame
        window.requestAnimationFrame = (cb) => (w.__held!.push(cb), 0)
        return
      }
      window.requestAnimationFrame = w.__raf!
      w.__held!.splice(0).forEach((cb) => window.requestAnimationFrame(cb))
    }, hold)
  const resetCode = async () => {
    await page.click(testid('mount-source-reset'))
    await page.click(testid('mount-source-reset-confirm'))
    await page.waitForFunction(
      (sel, args) => (document.querySelector(sel) as HTMLTextAreaElement | null)?.value.includes(args) ?? false,
      {},
      testid('mount-source-editor'),
      D7_ARGS,
    )
  }

  it('applies a D7 Day(...) edit as a preview draft, refuses one that needs a build, recovers from a failed render, and resets', async () => {
    page = await pages.open()
    page.setDefaultTimeout(30_000)
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(origin)
    const ids = await page.evaluate(async (mount) => {
      const signup = await fetch('/api/auth/sign-up/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Code Draft Tester',
          email: `rc199-${Date.now()}@test.dev`,
          password: 'password12345',
        }),
      })
      if (!signup.ok) throw new Error(await signup.text())
      const post = async (url: string, body: unknown) =>
        (
          await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          })
        ).json()
      const canvas = await post('/api/canvases', { name: 'RC-199 code drafts' })
      const html = `<!doctype html><html><head><meta name="doop-extension-mount" content="${mount}"></head><body></body></html>`
      const frame = await post(`/api/canvases/${canvas.id}/frames`, {
        name: 'Daily Check-in',
        x: 0,
        y: 0,
        width: 375,
        height: 810,
        html,
      })
      return { canvas: canvas.id as string, frame: frame.id as string }
    }, MOUNT)
    frameId = ids.frame
    await page.goto(`${origin}/c/${ids.canvas}?frame=${ids.frame}`)
    await page.waitForSelector(`iframe[data-mount-frame="${frameId}"]`)
    const row = `${testid('mount-layer-row')}[data-node-id="${D7}"]`
    /* the layer tree arrives with the mount's first tree; open each mount row once (its caret) until D7's shows */
    await page.waitForSelector(testid('mount-layer-row'))
    const opened = new Set<string>()
    for (let i = 0; i < 12 && !(await page.$(row)); i++) {
      for (const handle of await page.$$(testid('mount-layer-row'))) {
        const id = (await handle.evaluate((el) => el.getAttribute('data-node-id'))) ?? ''
        if (opened.has(id)) continue
        opened.add(id)
        await (await handle.$('[data-icon]'))?.click()
      }
      await new Promise((r) => setTimeout(r, 300))
    }
    await page.click(row)
    await page.waitForSelector(testid('mount-prop-heightDp'))
    /* pixels are compared in one state: Design tab, D7 selected, the pointer off the canvas, the camera settled */
    const designShot = async () => {
      await page.click(testid('mount-tab-design'))
      await page.mouse.move(2, 890)
      await new Promise((r) => setTimeout(r, 1500))
      return mountShot()
    }
    const px0 = await designShot()
    const h0 = await heightDp()
    await save('rc199-doop-1440-before.png')

    await page.click(testid('mount-tab-code'))
    await page.waitForFunction(
      (sel, args) => (document.querySelector(sel) as HTMLTextAreaElement | null)?.value.includes(args) ?? false,
      {},
      testid('mount-source-editor'),
      D7_ARGS,
    )
    expect(await page.$eval(testid('mount-source-editor'), (el) => (el as HTMLTextAreaElement).readOnly)).toBe(false)

    await retype(D7_ARGS, 'badge = "x9", gold = true, ring = false')
    await settled()
    expect(await status()).toBe('Applied')
    expect(await page.$eval(testid('mount-source-diff'), (el) => el.textContent ?? '')).toContain('badge = "x9"')
    await save('rc199-doop-1440-after-code.png')

    /* the Design value and the real pixels follow the applied code */
    const px1 = await designShot()
    const h1 = await heightDp()
    expect(Number(h1)).toBeLessThan(Number(h0))
    expect(px1.equals(px0)).toBe(false)
    await save('rc199-doop-1440-after-design.png')

    /* an edit that needs a build: refused with the mount's reason; pixels and Design value unchanged */
    await page.click(testid('mount-tab-code'))
    await retype('if (day.ring) 80.dp', 'if (day.ring) 90.dp')
    await settled()
    expect(await status()).toContain('needs a build')
    await save('rc199-doop-1440-refused.png')
    const pxR = await designShot()
    expect(pxR.equals(px1)).toBe(true)
    expect(await heightDp()).toBe(h1)

    /* a render failure after Apply: the mount's frame never draws the edit (its animation frames are held, as in a hung or
       throttled frame). No false success: the status names RENDER_FAILED, the edit stays unsent, and the Design value and the
       pixels are the last good state (the x9 draft); once frames run again the same Apply succeeds */
    await page.click(testid('mount-tab-code'))
    /* back to the applied text, so nothing is sent until the next edit */
    await retype('if (day.ring) 90.dp', 'if (day.ring) 80.dp')
    const mount = page.frames().find((f) => f.url().includes('/api/mounts/'))!
    await holdFrames(mount, true)
    await retype('gold = true, ring = false', 'gold = false, ring = false')
    await settled()
    expect(await status()).toContain('RENDER_FAILED')
    expect(await page.$eval(testid('mount-tab-code'), (el) => el.hasAttribute('data-dirty'))).toBe(true)
    await save('rc199-doop-1440-render-failed.png')
    await holdFrames(mount, false)
    expect((await designShot()).equals(px1)).toBe(true)
    expect(await heightDp()).toBe(h1)
    await page.click(testid('mount-tab-code'))
    await apply()
    expect(await status()).toBe('Applied')
    await save('rc199-doop-1440-retry-code.png')
    expect((await designShot()).equals(px1)).toBe(false)
    await save('rc199-doop-1440-retry.png')

    /* Reset: the authored code, Design value and composed pixels come back */
    await page.click(testid('mount-tab-code'))
    await resetCode()
    await save('rc199-doop-1440-reset-code.png')
    const px2 = await designShot()
    expect(await heightDp()).toBe(h0)
    expect(px2.equals(px0)).toBe(true)
    await save('rc199-doop-1440-reset.png')

    /* the same failure while another layer is picked: D3 is selected before the Apply's frame times out, so the source shown
       was read while the draft was pending. Once it fails the edit still shows as unsent, and the same Apply retries from D3
       without picking D7 again. Clicking a layer moves the camera, so D7's Design height is the check, not pixels. */
    await page.click(testid('mount-tab-code'))
    await holdFrames(mount, true)
    await retype(D7_ARGS, 'badge = "x9", gold = true, ring = false')
    await page.waitForSelector(`${testid('mount-source-status')}[data-status="applying"]`)
    await page.click(`${testid('mount-layer-row')}[data-node-id="DailyCheckin.D3"]`)
    await page.waitForFunction(
      (sel) => document.querySelector(sel)?.getAttribute('data-status') === 'error',
      {},
      testid('mount-source-status'),
    )
    expect(await status()).toContain('RENDER_FAILED')
    await page.waitForFunction((sel) => !!document.querySelector(sel), { timeout: 5_000 }, testid('mount-source-apply'))
    expect(await page.$eval(testid('mount-tab-code'), (el) => el.hasAttribute('data-dirty'))).toBe(true)
    await save('rc199-doop-1440-switch-failed.png')
    await holdFrames(mount, false)
    await apply()
    expect(await status()).toBe('Applied')
    await save('rc199-doop-1440-switch-retry.png')
    await page.click(row)
    await page.click(testid('mount-tab-design'))
    await page.waitForSelector(testid('mount-prop-heightDp'))
    expect(await heightDp()).toBe(h1)
    await page.click(testid('mount-tab-code'))
    await resetCode()
    await page.click(testid('mount-tab-design'))
    await page.waitForSelector(testid('mount-prop-heightDp'))
    expect(await heightDp()).toBe(h0)

    /* phone width: the same Apply from the Inspector sheet's Code tab, then the canvas behind it */
    await page.setViewport({ width: 390, height: 844 })
    await new Promise((r) => setTimeout(r, 1500))
    /* the Agents panel opens as a sheet over everything on a phone: close it so the canvas shows */
    await page.click('[aria-label="Close panel"]')
    const phoneShot = async () => {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.keyboard.down('Shift')
      await page.keyboard.press('Digit1')
      await page.keyboard.up('Shift')
      await page.mouse.move(2, 400)
      await new Promise((r) => setTimeout(r, 1500))
      return mountShot()
    }
    const ph0 = await phoneShot()
    await save('rc199-doop-390-before.png')
    /* opens the Inspector sheet on Code and waits for it to stop sliding in, so a click lands where the button is */
    const sheet = async () => {
      await page.click(testid('canvas-inspector-toggle'))
      await page.click(testid('mount-tab-code'))
      await page.waitForSelector(testid('mount-source-editor'))
      let was = ''
      for (let i = 0; i < 40; i++) {
        const box = JSON.stringify(await (await page.$(testid('mount-source-reset')))?.boundingBox())
        if (box === was) break
        was = box
        await new Promise((r) => setTimeout(r, 100))
      }
    }
    await sheet()
    await retype(D7_ARGS, 'badge = "x9", gold = true, ring = false')
    await settled()
    expect(await status()).toBe('Applied')
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
    await save('rc199-doop-390-code.png')
    await page.click('[data-inspector-panel] [aria-label="Close"]')
    await page.waitForFunction(() => !document.querySelector('[data-inspector-panel]'))
    const ph1 = await phoneShot()
    expect(ph1.equals(ph0)).toBe(false)
    await save('rc199-doop-390-after.png')
    await sheet()
    await resetCode()
    await page.click('[data-inspector-panel] [aria-label="Close"]')
    await page.waitForFunction(() => !document.querySelector('[data-inspector-panel]'))
    expect((await phoneShot()).equals(ph0)).toBe(true)
    await save('rc199-doop-390-reset.png')
  }, 180_000)
})
