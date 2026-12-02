import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { HTTPRequest, Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { openBrowser, serveBuilt, type BuiltServer, type TestBrowser } from './browser'
import { until as poll } from './support/until'
import { freePort, startServer, type Server } from './harness'

/* The whole loop in the real editor, over the real server: make a component
   from the Layers menu, place it from the panel, change an instance from the
   Design panel, watch a main's change arrive in the live iframe, undo, detach. */

const SHOTS = process.env.COMPONENT_SHOTS

describe.skipIf(!findBrowserPath())('components in the editor', { timeout: 60_000 }, () => {
  let web: BuiltServer
  let server: Server
  let browser: TestBrowser
  let page: Page
  let canvasId: string
  let frameId: string

  const canvas = () =>
    page.evaluate(
      async (id) =>
        (await (await fetch(`/api/canvases/${id}`)).json()) as {
          components?: { id: string; name: string; rev: number }[]
          frames: { id: string; html: string }[]
        },
      canvasId,
    )
  const frameHtml = async () => (await canvas()).frames.find((frame) => frame.id === frameId)!.html

  async function clickByText(text: string, scope = 'body') {
    await page.waitForFunction(
      (t, s) =>
        [...document.querySelector(s)!.querySelectorAll('button,[role="menuitem"],[role="radio"]')].some((el) =>
          el.textContent?.trim().startsWith(t),
        ),
      {},
      text,
      scope,
    )
    await page.evaluate(
      (t, s) => {
        const el = [
          ...document.querySelector(s)!.querySelectorAll<HTMLElement>('button,[role="menuitem"],[role="radio"]'),
        ].find((candidate) => candidate.textContent?.trim().startsWith(t))!
        el.click()
      },
      text,
      scope,
    )
  }

  /* the Layers panel's faces are Radix tabs, which switch on a real pointer press */
  async function switchTab(label: string) {
    const tabs = await page.$$('[data-slot="panel-icon-tab"]')
    for (const tab of tabs) {
      const text = await tab.evaluate((el) => el.textContent?.trim() ?? '')
      if (text === label) {
        await tab.click()
        return
      }
    }
    throw new Error(`no ${label} tab`)
  }

  async function shortcut(key: string, shift = false) {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.down('Meta')
    if (shift) await page.keyboard.down('Shift')
    await page.keyboard.press(key as never)
    if (shift) await page.keyboard.up('Shift')
    await page.keyboard.up('Meta')
  }

  /** a state the server holds, asked for again until it is there */
  const until = (check: () => Promise<boolean>, what: string) => poll(check, { timeout: 10_000, interval: 25, what })

  beforeAll(async () => {
    const port = await freePort()
    web = await serveBuilt({
      '/api': { target: `http://localhost:${port}` },
      '/ws': { target: `ws://localhost:${port}`, ws: true },
      '/i': { target: `http://localhost:${port}` },
    })
    const origin = web.origin
    server = await startServer({ PORT: String(port), BETTER_AUTH_URL: origin })
    browser = await openBrowser()
    page = await browser.newPage()
    page.setDefaultTimeout(10_000)
    await page.setViewport({ width: 1400, height: 900 })
    await page.goto(origin)
    const seeded = await page.evaluate(async () => {
      const signup = await fetch('/api/auth/sign-up/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Designer', email: 'components@test.dev', password: 'password12345' }),
      })
      if (!signup.ok) throw new Error(await signup.text())
      const made = await (
        await fetch('/api/canvases', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Components' }),
        })
      ).json()
      const frame = await (
        await fetch(`/api/canvases/${made.id}/frames`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Screen',
            x: 100,
            y: 100,
            width: 420,
            height: 320,
            html: `<!doctype html><html><head><style>.pill{display:inline-block;padding:8px 14px;border-radius:99px;background:#111;color:#fff;font:14px sans-serif}.pill[data-tone="ghost"]{background:#eee;color:#111}</style></head><body style="margin:20px"><button class="pill"><span class="pill-label">Buy now</span></button></body></html>`,
          }),
        })
      ).json()
      return { canvasId: made.id as string, frameId: frame.id as string }
    })
    canvasId = seeded.canvasId
    frameId = seeded.frameId
    /* a lock is real (CHE-6626): only a user in DOOP_LOCK_OWNERS unlocks, so reboot the same database and port
       with this session's user as the owner; the cookie stays valid across the restart */
    const ownerId = await page.evaluate(
      async () => ((await (await fetch('/api/auth/get-session')).json()) as { user: { id: string } }).user.id,
    )
    const dataDir = server.dataDir
    void server.stop({ keepData: true })
    await server.stopped
    server = await startServer({ DOOP_LOCK_OWNERS: ownerId, BETTER_AUTH_URL: origin }, dataDir)
    await page.goto(`${origin}/c/${canvasId}`)
    await page.waitForSelector('[data-slot="frame-section-heading"]')
  }, 60_000)

  afterAll(async () => {
    await page?.close()
    await browser?.close()
    await web?.close()
    await server?.stop()
  })

  it('makes a component from the layers menu', async () => {
    /* select the frame and open its row, then right-click the button's */
    await page.waitForSelector(`[data-row-key="${frameId}"]`, { timeout: 10_000 }).catch(() => undefined)
    await page.evaluate((id) => {
      const row = document.querySelector<HTMLElement>(`[data-row-key="${id}"]`)
      row?.click()
    }, frameId)
    const rowSelector = `[data-row-key^="${frameId}|"]`
    await page.waitForSelector(rowSelector)
    const row = await page.$(rowSelector)
    await row!.click({ button: 'right' })
    await clickByText('Create component')
    await until(async () => ((await canvas()).components?.length ?? 0) === 1, 'the component')
    const made = (await canvas()).components![0]!
    expect(made.name).toBe('Pill')
    expect(await frameHtml()).toContain(`data-doop-component="${made.id}"`)

    /* undo takes back this step, not whatever came before it, and redo links the main again */
    await shortcut('z')
    await until(async () => !(await frameHtml()).includes('data-doop-component='), 'undo of the create')
    await shortcut('z', true)
    await until(async () => (await frameHtml()).includes(`data-doop-component="${made.id}"`), 'redo of the create')
  })

  it('lists it in the panel with a preview, and places it into the selected frame', async () => {
    await switchTab('Components')
    await page.waitForSelector('[data-component-card="Pill"] iframe')
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/panel.png` })
    /* a click on the card places nothing; its menu does, once: every insert the page asks
       the server for from the click on is counted */
    const inserts: string[] = []
    const countInsert = (request: HTTPRequest) => {
      if (request.method() === 'POST' && request.url().endsWith(`/api/frames/${frameId}/instances`)) {
        inserts.push(request.url())
      }
    }
    page.on('request', countInsert)
    try {
      await page.click('[data-component-card="Pill"] iframe')
      expect(await frameHtml()).not.toContain(' data-doop-instance=')
      await Promise.all([
        page.waitForResponse(
          (response) => response.request().method() === 'POST' && response.url().endsWith('/instances'),
        ),
        (async () => {
          await page.click('[data-component-card="Pill"] [data-component-menu]')
          await clickByText('Insert instance')
        })(),
      ])
      await until(async () => (await frameHtml()).includes(' data-doop-instance='), 'the instance')
    } finally {
      page.off('request', countInsert)
    }
    expect(inserts).toHaveLength(1)
    expect((await frameHtml()).split(' data-doop-instance=')).toHaveLength(2)
    expect(await frameHtml()).toContain('Buy now')
  })

  it('edits an instance from the design panel, and undo takes it back', async () => {
    await switchTab('Layers')
    const instance = await page.evaluateHandle((id) => {
      const rows = [...document.querySelectorAll<HTMLElement>(`[data-row-key^="${id}|"]`)]
      return rows.find((row) => row.querySelector('[data-component-icon="instance"]')) ?? null
    }, frameId)
    await (instance.asElement() as unknown as { click(): Promise<void> }).click()
    await page.waitForSelector('[data-slot="component-section"]')
    /* an instance wears its own glyph, never the main's */
    expect(await page.$('[data-slot="component-section"] [data-component-icon="instance"]')).not.toBeNull()
    expect(await page.$('[data-slot="component-section"] [data-component-icon="main"]')).toBeNull()
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/instance.png` })
    const field = await page.waitForSelector('[data-slot="component-section"] input')
    await field!.click({ count: 3 })
    await field!.type('Sign up')
    await page.keyboard.press('Enter')
    await until(async () => (await frameHtml()).includes('Sign up'), 'the prop to save')
    expect(await frameHtml()).toMatch(/data-doop-props="[^"]*Sign up/)

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await shortcut('z')
    await until(async () => !(await frameHtml()).includes('Sign up'), 'undo')
  })

  it('takes no instance edits while the frame is locked', async () => {
    const setLocked = (locked: boolean) =>
      page.evaluate(
        async (id, value) => {
          const res = await fetch(`/api/frames/${id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ locked: value }),
          })
          if (!res.ok) throw new Error(await res.text())
        },
        frameId,
        locked,
      )
    const disabled = () =>
      page.evaluate(() => document.querySelector<HTMLInputElement>('[data-slot="component-section"] input')?.disabled)
    await setLocked(true)
    await until(async () => (await disabled()) === true, 'the fields to lock')
    await setLocked(false)
    await until(async () => (await disabled()) === false, 'the fields to unlock')
  })

  it('carries a main’s change into the instance live, and detach cuts only that link', async () => {
    const { components } = await canvas()
    await page.evaluate(
      async (id, component) => {
        const res = await fetch(`/api/canvases/${id}/components/${component}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ find: 'class="pill"', replace: 'class="pill live-update"' }),
        })
        if (!res.ok) throw new Error(await res.text())
      },
      canvasId,
      components![0]!.id,
    )
    await until(async () => {
      const frames = page.frames()
      for (const frame of frames) {
        const count = await frame
          .evaluate(() => document.querySelectorAll('[data-doop-instance].live-update').length)
          .catch(() => 0)
        if (count > 0) return true
      }
      return false
    }, 'the live iframe to update')

    /* detach lives in the element's context menu, here from its Layers row */
    const instanceRow = await page.evaluateHandle((id) => {
      const rows = [...document.querySelectorAll<HTMLElement>(`[data-row-key^="${id}|"]`)]
      return rows.find((row) => row.querySelector('[data-component-icon="instance"]')) ?? null
    }, frameId)
    await (instanceRow.asElement() as unknown as { click(o: { button: string }): Promise<void> }).click({
      button: 'right',
    })
    await clickByText('Detach instance')
    await until(async () => !(await frameHtml()).includes(' data-doop-instance='), 'the detach')
    const html = await frameHtml()
    expect(html).toContain(' data-doop-component=')
    expect(html.match(/live-update/g)!.length).toBeGreaterThanOrEqual(2)

    /* cut loose, it still wears the component's styles: a ghost-free dark pill on the page */
    await until(async () => {
      for (const frame of page.frames()) {
        const background = await frame
          .evaluate(() => {
            const el = document.querySelector('[data-doop-detached-from]')
            return el ? getComputedStyle(el).backgroundColor : null
          })
          .catch(() => null)
        if (background === 'rgb(17, 17, 17)') return true
      }
      return false
    }, 'the detached instance to keep its look')
  })

  it('renames a component from the panel menu, and Escape keeps the old name', async () => {
    const name = async () => (await canvas()).components![0]!.name
    const field = '[data-component-card] input[aria-label="Component name"]'
    await switchTab('Components')
    await page.waitForSelector('[data-component-card="Pill"]')

    /* Escape leaves the name alone */
    await page.click('[data-component-card="Pill"] [data-component-menu]')
    await clickByText('Rename')
    await page.waitForSelector(field)
    await page.keyboard.type('Nope')
    await page.keyboard.press('Escape')
    await page.waitForSelector(field, { hidden: true })
    expect(await name()).toBe('Pill')

    /* the field opens with the name selected, so typing replaces it */
    await page.click('[data-component-card="Pill"] [data-component-menu]')
    await clickByText('Rename')
    await page.waitForSelector(field)
    expect(await page.$eval(field, (el) => document.activeElement === el)).toBe(true)
    await page.keyboard.type('Badge')
    await page.keyboard.press('Enter')
    await until(async () => (await name()) === 'Badge', 'the rename to save')
    await page.waitForSelector('[data-component-card="Badge"]')

    /* the main's Layers row renames it too */
    await switchTab('Layers')
    const mainRow = await page.evaluate((id) => {
      const rows = [...document.querySelectorAll<HTMLElement>(`[data-row-key^="${id}|"]`)]
      return rows.find((row) => row.querySelector('[data-component-icon="main"]'))?.dataset.rowKey ?? ''
    }, frameId)
    await page.click(`[data-row-key="${mainRow}"] > span:nth-of-type(3)`, { count: 2 })
    const rowField = 'input[aria-label="Item name"]'
    await page.waitForSelector(rowField)
    await page.keyboard.type('Tag')
    await page.keyboard.press('Enter')
    await until(async () => (await name()) === 'Tag', 'the rename from the layers row')
  })

  it('names an instance’s layer on its own from its Layers row, as Figma does', async () => {
    const component = async () => (await canvas()).components!.find((def) => def.name === 'Tag')!
    const { id } = await component()
    await switchTab('Components')
    await page.click('[data-component-card="Tag"] [data-component-menu]')
    await clickByText('Insert instance')
    await until(async () => (await frameHtml()).includes(` data-doop-instance="${id}"`), 'the instance')
    await switchTab('Layers')
    const instanceRow = await page.waitForFunction(
      (frame) =>
        [...document.querySelectorAll<HTMLElement>(`[data-row-key^="${frame}|"]`)].find((row) =>
          row.querySelector('[data-component-icon="instance"]'),
        )?.dataset.rowKey,
      {},
      frameId,
    )
    const rowKey = (await instanceRow.jsonValue()) as string
    /* unnamed, the row shows the component's name */
    expect(await page.$eval(`[data-row-key="${rowKey}"]`, (row) => row.textContent)).toContain('Tag')
    await page.click(`[data-row-key="${rowKey}"] > span:nth-of-type(3)`, { count: 2 })
    await page.waitForSelector('input[aria-label="Item name"]')
    await page.keyboard.type('Hero CTA')
    await page.keyboard.press('Enter')
    const named = (html: string) =>
      new RegExp(
        `data-doop-instance="${id}"[^>]*data-doop-name="Hero CTA"|data-doop-name="Hero CTA"[^>]*data-doop-instance="${id}"`,
      ).test(html)
    await until(async () => named(await frameHtml()), 'the instance to carry its own name')
    expect((await component()).name).toBe('Tag')
    await page.waitForFunction(
      (key) => document.querySelector(`[data-row-key="${key}"]`)?.textContent?.includes('Hero CTA'),
      {},
      rowKey,
    )

    /* a change to the main reaches the instance and leaves its name alone */
    await page.evaluate(
      async (canvas, ref) => {
        const res = await fetch(`/api/canvases/${canvas}/components/${ref}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ find: 'class="pill live-update"', replace: 'class="pill live-update renamed-check"' }),
        })
        if (!res.ok) throw new Error(await res.text())
      },
      canvasId,
      id,
    )
    await until(async () => {
      const html = await frameHtml()
      return html.includes('renamed-check') && named(html)
    }, 'the main’s change to arrive with the name kept')

    /* a layer name the main carries is inherited, not the instance's own: an
       unnamed instance still shows the component's name */
    await page.evaluate(
      async (canvas, ref) => {
        const res = await fetch(`/api/canvases/${canvas}/components/${ref}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            find: 'class="pill live-update renamed-check"',
            replace: 'class="pill live-update renamed-check" data-doop-name="Old layer"',
          }),
        })
        if (!res.ok) throw new Error(await res.text())
      },
      canvasId,
      id,
    )
    await until(
      async () => (await frameHtml()).includes('data-doop-name="Old layer"'),
      'the main to carry a layer name',
    )
    await switchTab('Components')
    await page.click('[data-component-card="Tag"] [data-component-menu]')
    await clickByText('Insert instance')
    await until(
      async () => (await frameHtml()).split(` data-doop-instance="${id}"`).length - 1 >= 2,
      'the second instance',
    )
    await switchTab('Layers')
    const labels = async () =>
      page.evaluate(
        (frame) =>
          [...document.querySelectorAll<HTMLElement>(`[data-row-key^="${frame}|"]`)]
            .filter((row) => row.querySelector('[data-component-icon="instance"]'))
            .map((row) => row.textContent ?? ''),
        frameId,
      )
    await until(async () => (await labels()).length >= 2, 'both instance rows')
    const shown = await labels()
    expect(shown.some((text) => text.includes('Hero CTA'))).toBe(true)
    expect(shown.some((text) => text.includes('Old layer'))).toBe(false)
    expect(shown.filter((text) => text.includes('Tag')).length).toBeGreaterThanOrEqual(1)

    /* the instance's own name stays its own even when the main takes the same one */
    await page.evaluate(
      async (canvas, ref) => {
        const res = await fetch(`/api/canvases/${canvas}/components/${ref}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ find: 'data-doop-name="Old layer"', replace: 'data-doop-name="Hero CTA"' }),
        })
        if (!res.ok) throw new Error(await res.text())
      },
      canvasId,
      id,
    )
    await until(async () => {
      const now = await labels()
      return (
        now.length >= 2 &&
        now.filter((text) => text.includes('Hero CTA')).length === 1 &&
        now.some((text) => text.includes('Tag'))
      )
    }, 'the named instance to keep its name and the other to show the component’s')
  })

  it('renames a standalone main’s component and its frame from the Layers row', async () => {
    const made = await page.evaluate(async (id) => {
      const post = async (url: string, body: unknown) => {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!res.ok) throw new Error(await res.text())
        return res.json()
      }
      const frame = await post(`/api/canvases/${id}/frames`, {
        name: 'Shape',
        x: 700,
        y: 100,
        width: 80,
        height: 80,
        html: '<!doctype html><html><head></head><body data-doop-canvas-element="true"><div data-doop-id="dotdot" data-doop-drawing="rect" style="width:80px;height:80px;background:#0177d3"></div></body></html>',
      })
      const { component } = await post(`/api/canvases/${id}/components`, {
        name: 'Dot',
        frameId: frame.id,
        element: 'dotdot',
      })
      return { frameId: frame.id as string, componentId: component.id as string }
    }, canvasId)
    const state = async () => {
      const data = await canvas()
      return {
        component: data.components!.find((def) => def.id === made.componentId)!.name,
        frame: (data.frames as { id: string; name?: string }[]).find((frame) => frame.id === made.frameId)!.name,
      }
    }
    const row = await page.waitForFunction(
      (id) =>
        [...document.querySelectorAll<HTMLElement>(`[data-row-key^="${id}"]`)].find((el) =>
          el.querySelector('[data-component-icon="main"]'),
        )?.dataset.rowKey,
      {},
      made.frameId,
    )
    const rowKey = (await row.jsonValue()) as string
    await page.click(`[data-row-key="${rowKey}"] > span:nth-of-type(3)`, { count: 2 })
    await page.waitForSelector('input[aria-label="Item name"]')
    await page.keyboard.type('Marker')
    await page.keyboard.press('Enter')
    await until(async () => {
      const now = await state()
      return now.component === 'Marker' && now.frame === 'Marker'
    }, 'the component and its frame to take the new name')

    const renameRow = async (value: string) => {
      await page.click(`[data-row-key="${rowKey}"] > span:nth-of-type(3)`, { count: 2 })
      await page.waitForSelector('input[aria-label="Item name"]')
      await page.keyboard.down('Meta')
      await page.keyboard.press('a')
      await page.keyboard.up('Meta')
      await page.keyboard.type(value)
      await page.keyboard.press('Enter')
    }
    const renameFrameOnServer = (name: string) =>
      page.evaluate(
        async (id, next) => {
          const res = await fetch(`/api/frames/${id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: next }),
          })
          if (!res.ok) throw new Error(await res.text())
        },
        made.frameId,
        name,
      )

    /* the frame takes the name the server saved, not what was typed */
    await renameFrameOnServer('Shape')
    await until(async () => (await state()).frame === 'Shape', 'the frame to be renamed apart')
    await renameRow('Pin <b>')
    await until(async () => {
      const now = await state()
      return now.component === 'Pin b' && now.frame === 'Pin b'
    }, 'both to take the cleaned name')

    /* typing the component's own name still brings a frame that drifted back to it */
    await renameFrameOnServer('Shape')
    await until(async () => (await state()).frame === 'Shape', 'the frame to be renamed apart again')
    await renameRow('Pin b')
    await until(async () => (await state()).frame === 'Pin b', 'the frame to follow the unchanged name')
  })

  /** a component made over the API, its markup and rules as given */
  const makeComponent = (component: { name: string; html: string; css: string }) =>
    page.evaluate(
      async (id, body) => {
        const res = await fetch(`/api/canvases/${id}/components`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!res.ok) throw new Error(await res.text())
      },
      canvasId,
      component,
    )

  /** a card's preview once its sheet has reported its size: an iframe below the fold
      may wait to lay out until it is scrolled to, as the panel's own would */
  async function readyPreview(name: string) {
    const card = `[data-component-card="${name}"]`
    await page.waitForSelector(card)
    await page.$eval(card, (el) => el.scrollIntoView({ block: 'center' }))
    const frame = await page.waitForSelector(`${card} [data-component-thumb="ready"] iframe`)
    return frame!
  }

  it('fits a component bigger than a preview cell whole into its card, with nothing to scroll', async () => {
    /* a slide-sized card whose root takes the height of what it is in, as agents write them */
    await makeComponent({
      name: 'Stat Card',
      html: '<div class="stat"><div class="stat-value">3,312</div></div>',
      css: '.stat{box-sizing:border-box;height:100%;padding:56px;overflow:hidden;background:#111}.stat-value{width:480px;height:400px}',
    })
    await makeComponent({
      name: 'Banner',
      html: '<div class="banner">Launch week</div>',
      css: '.banner{width:4000px;height:1000px;background:#111}',
    })
    await switchTab('Components')
    const fit = async (name: string) => {
      const frame = await readyPreview(name)
      /* the sheet is in an iframe of its own origin, read from inside it */
      const sheet = await (await frame.contentFrame())!.evaluate(() => {
        const root = document.documentElement
        return { size: [root.scrollWidth, root.scrollHeight], scrolls: getComputedStyle(root).overflow !== 'hidden' }
      })
      const shown = await frame.evaluate((el) => {
        const well = el.parentElement!.getBoundingClientRect()
        const box = el.getBoundingClientRect()
        return {
          sandbox: el.getAttribute('sandbox'),
          frame: [(el as HTMLIFrameElement).offsetWidth, (el as HTMLIFrameElement).offsetHeight],
          inside:
            box.top >= well.top - 0.5 &&
            box.bottom <= well.bottom + 0.5 &&
            box.left >= well.left - 0.5 &&
            box.right <= well.right + 0.5,
        }
      })
      return { ...sheet, ...shown }
    }
    /* each with the cell's 20px around it: all of the sheet in the frame, and the frame in the
       well; isolated as frames on the canvas are, so its markup never asks the app as the viewer */
    const whole = { scrolls: false, inside: true, sandbox: 'allow-scripts' }
    expect(await fit('Stat Card')).toEqual({ ...whole, size: [720, 552], frame: [720, 552] })
    expect(await fit('Banner')).toEqual({ ...whole, size: [4040, 1040], frame: [4040, 1040] })
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/big-previews.png` })
  })

  it('shows a preview before every image in it has loaded', async () => {
    /* an image host that never answers, so the sheet's load event never comes */
    const hang = http.createServer(() => {})
    await new Promise<void>((resolve) => hang.listen(0, '127.0.0.1', resolve))
    const { port } = hang.address() as AddressInfo
    try {
      await makeComponent({
        name: 'Photo Card',
        html: `<div class="photo"><img src="http://127.0.0.1:${port}/photo.jpg" width="400" height="300" alt=""></div>`,
        css: '.photo{width:400px;height:900px;background:#111}',
      })
      await switchTab('Components')
      const frame = await readyPreview('Photo Card')
      expect(await frame.evaluate((el) => [(el as HTMLIFrameElement).offsetWidth, el.offsetHeight])).toEqual([720, 940])
      /* fitted while the image is still on its way */
      expect(await (await frame.contentFrame())!.evaluate(() => document.readyState)).not.toBe('complete')
    } finally {
      hang.closeAllConnections()
      hang.close()
    }
  })

  it('opens the card’s menu on a right-click, with the entries of its “…” button', async () => {
    const card = '[data-component-card="Tag"]'
    const entries = (slot: string) =>
      page.$$eval(`[data-slot="${slot}"]`, (items) => items.map((item) => item.textContent?.trim() ?? ''))
    await switchTab('Components')
    await readyPreview('Tag')

    await page.click(`${card} [data-component-thumb]`, { button: 'right' })
    await page.waitForSelector('[data-slot="context-menu-content"]')
    const rightClick = await entries('context-menu-item')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-slot="context-menu-content"]', { hidden: true })

    await page.click(`${card} [data-component-menu]`)
    await page.waitForSelector('[data-slot="dropdown-menu-content"]')
    const button = await entries('dropdown-menu-item')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-slot="dropdown-menu-content"]', { hidden: true })

    expect(rightClick).toEqual(['Insert instance', 'Rename', 'Go to main', 'Delete component'])
    expect(rightClick).toEqual(button)

    /* Rename from the right-click menu opens the field, focused, as the button's does */
    const field = `${card} input[aria-label="Component name"]`
    await page.click(`${card} [data-component-thumb]`, { button: 'right' })
    await clickByText('Rename', '[data-slot="context-menu-content"]')
    await page.waitForSelector(field)
    expect(await page.$eval(field, (el) => document.activeElement === el)).toBe(true)
    await page.keyboard.press('Escape')
    await page.waitForSelector(field, { hidden: true })
  })
})
