import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import type { CanvasRole } from '../shared/canvasRole'
import type { Frame } from '../shared/types'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'

type PickedRoots = { picked: string[]; matches: number[]; roots: string[]; sections: number; paragraphs: number }

declare global {
  interface Window {
    canvasClipboardEvents?: string[]
    canvasClipboardHarness: {
      seed: (frames: Frame[], role?: CanvasRole) => void
      pick: (...selectors: string[]) => void
      frames: () => Frame[]
      picked: () => string[]
      primary: () => string | undefined
      pickedRoots: () => PickedRoots
      lockFrame: () => void
      notice: () => string | undefined
      undo: () => Promise<void>
    }
  }
}

const HTML = `<!doctype html><html><body style="margin:0;padding:20px">
  <section id="card" style="width:200px;height:100px"><h1>Card</h1><button>Action</button></section>
  <p id="other">Other element</p>
</body></html>`
const FRAME: Frame = {
  id: 'f',
  canvasId: 'c',
  name: 'Frame',
  x: 0,
  y: 0,
  width: 400,
  height: 300,
  html: HTML,
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'Tester',
}

/* These tests go through the real system clipboard. On macOS headless Chromium
   shares the OS pasteboard with everything else on the machine and its reads
   race its writes, so the file is skipped there unless asked for. */
const CLIPBOARD_IS_RELIABLE = process.platform !== 'darwin' || !!process.env.DOOP_CLIPBOARD_TESTS

describe.skipIf(!findBrowserPath() || !CLIPBOARD_IS_RELIABLE)('canvas clipboard shortcuts', { timeout: 20_000 }, () => {
  const pages = pagePerTest({ permissions: ['clipboard-read', 'clipboard-sanitized-write'] })
  let page: Page
  let created: Partial<Frame>[] = []
  let uploads = 0
  let deleted: string[] = []
  const errors: string[] = []

  /* Headless Chromium on macOS binds copy and paste in the OS menu, not in
     Blink, so a key chord alone never fires the clipboard events there; the
     editing command goes along with the key (a macOS-only CDP option). */
  async function chord(key: 'c' | 'x' | 'v') {
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    const commands = process.platform === 'darwin' ? [{ c: 'copy', x: 'cut', v: 'paste' }[key]] : undefined
    await page.keyboard.down(mod)
    await page.keyboard.press(key, { commands })
    await page.keyboard.up(mod)
  }

  async function count(selector: string) {
    return page.evaluate((selector) => {
      const html = window.canvasClipboardHarness.frames()[0]!.html
      return new DOMParser().parseFromString(html, 'text/html').querySelectorAll(selector).length
    }, selector)
  }

  async function expectPastedPair() {
    expectPair(await page.evaluate(() => window.canvasClipboardHarness.pickedRoots()))
  }

  /* Which elements of the frame are picked, by identity (`pickedRoots` in the fixture): every picked
     selector must match exactly one element, and the pair must be the second `section` and the second
     `p`, the two roots the paste inserted (the source `#card` and `#other` come first). */
  function expectPair(found: PickedRoots) {
    expect(found.sections).toBe(2)
    expect(found.paragraphs).toBe(2)
    expect(found.matches).toEqual([1, 1])
    expect([...found.roots].sort()).toEqual(['p[2]', 'section[2]'])
  }

  async function copyImage() {
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 2
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((blob) => {
          if (blob) resolve(blob)
          else reject(new Error('Could not create clipboard image'))
        }),
      )
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    })
  }

  /* the frame's name at its left end, clear of a picked element's rotate zones */
  async function clickFrameTitle(button: 'left' | 'right' = 'left') {
    await page.click('[data-frame-title]', { button, offset: { x: 4, y: 9 } })
  }

  async function choose(label: string) {
    const handle = await page.waitForFunction(
      (label) =>
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (el) => el.firstChild?.textContent === label,
        ),
      {},
      label,
    )
    const item = await handle.asElement()?.toElement('div')
    if (!item) throw new Error(`Missing menu item: ${label}`)
    await item.click()
    await page.waitForSelector('[role="menu"]', { hidden: true })
  }

  /* a double-click on text opens it for editing */
  async function editText() {
    const doc = (await (await page.$('iframe[data-doop-frame]'))!.contentFrame())!
    const inner = await doc.$eval('h1', (el) => el.getBoundingClientRect().toJSON())
    const outer = await page.$eval('iframe[data-doop-frame]', (el) => el.getBoundingClientRect().toJSON())
    const zoom = outer.width / FRAME.width
    await page.mouse.click(outer.x + (inner.x + 5) * zoom, outer.y + (inner.y + 5) * zoom, { count: 2 })
    await doc.waitForSelector('[contenteditable]')
    return doc
  }

  beforeEach(async () => {
    created = []
    uploads = 0
    deleted = []
    page = await pages.open()
    page.setDefaultTimeout(4_000)
    await page.setViewport({ width: 1200, height: 900 })
    page.on('pageerror', (err) => errors.push(String(err)))
    // CanvasPage installs the real shortcuts; its live server connection is outside this test.
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(window, 'WebSocket', {
        value: class {
          readyState = 0
          static OPEN = 1
          close() {}
        },
      })
    })
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const path = new URL(request.url()).pathname
      if (path.startsWith('/api/frames/') && request.method() === 'DELETE')
        deleted.push(path.slice('/api/frames/'.length))
      if (path === '/api/canvases/c/frames' && request.method() === 'POST') {
        const frame: Partial<Frame> = JSON.parse(request.postData()!)
        created.push(frame)
        await request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ...FRAME, ...frame, id: `new${created.length}` }),
        })
      } else if (path === '/api/canvases/c/assets') {
        uploads++
        await request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ url: '/clipboard-image.png' }),
        })
      } else if (path === '/api/canvases/c/fonts') {
        await request.respond({ status: 200, contentType: 'application/json', body: '[]' })
      } else if (path === '/api/canvases/c/bridge') {
        /* the activity panel's bridge chat reads `agents`, so `{}` would crash it */
        const bridge = { agentRef: null, agentName: null, agents: [], watcherSeenAt: null, status: 'no_agent_selected' }
        await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(bridge) })
      } else if (path === '/api/auth/get-session') {
        /* signed out, as the server says it: a `{}` session has no `user` */
        await request.respond({ status: 200, contentType: 'application/json', body: 'null' })
      } else if (path.startsWith('/api/')) {
        await request.respond({ status: 200, contentType: 'application/json', body: '{}' })
      } else await request.continue()
    })
    await page.goto(fixtureUrl('canvasClipboard.html'))
    await page.waitForFunction(() => !!window.canvasClipboardHarness && !!document.querySelector('.stage'))
    await page.evaluate((frame) => {
      localStorage.clear()
      window.canvasClipboardHarness.seed([frame])
    }, FRAME)
    await page.waitForSelector('iframe[data-doop-frame]')
    const doc = (await (await page.$('iframe[data-doop-frame]'))!.contentFrame())!
    await doc.waitForSelector('#card')
    await page.evaluate(() => navigator.clipboard.writeText('external text'))
  })

  afterAll(() => {
    expect(errors).toEqual([])
  })

  it('copies a whole element after a screenshot and pastes its children as one undo step', async () => {
    await copyImage()
    await page.evaluate(() => window.canvasClipboardHarness.pick('#card'))
    await chord('c')
    await chord('v')
    await expect.poll(() => count('section')).toBe(2)
    const doc = (await (await page.$('iframe[data-doop-frame]'))!.contentFrame())!
    await doc.waitForSelector('#card-copy')
    expect(await count('#card-copy h1, #card-copy button')).toBe(2)
    expect(uploads).toBe(0)
    await page.evaluate(() => window.canvasClipboardHarness.undo())
    expect(await count('section')).toBe(1)
  })

  it('pastes a newer external image instead of stale copied elements', async () => {
    await page.evaluate(() => window.canvasClipboardHarness.pick('#card'))
    await chord('c')
    await copyImage()
    await chord('v')
    await expect.poll(() => uploads).toBe(1)
    /* the picture lands as a frame of its own once it has uploaded. The test
       waits for that request: left in flight, it arrived during the next
       test, after `created` was emptied, and was counted as that test's */
    await expect.poll(() => created.length).toBe(1)
    expect(await count('section')).toBe(1)
  })

  it('does not paste an old element when external text replaced the clipboard', async () => {
    await page.evaluate(() => window.canvasClipboardHarness.pick('#card'))
    await chord('c')
    await page.evaluate(() => navigator.clipboard.writeText('new external text'))
    /* the write's promise settles before headless Chromium has committed it to the
       clipboard the paste reads, so a paste right away could still see the token */
    await page.waitForFunction(() => navigator.clipboard.readText().then((text) => text === 'new external text'))
    await chord('v')
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    )
    expect(await count('section')).toBe(1)
    expect(created).toHaveLength(0)
  })

  it('copies and pastes immediately after leaving text editing with Escape', async () => {
    const doc = await editText()
    await page.keyboard.press('Escape')
    await doc.waitForSelector('[contenteditable]', { hidden: true })
    /* Escape hands the keyboard back to the page; the copy event must fire
       on this window, not inside the frame's document */
    await page.waitForFunction(() => document.activeElement?.tagName !== 'IFRAME')
    await chord('c')
    await chord('v')
    await expect.poll(() => count('h1')).toBe(2)
    await doc.waitForFunction(() => document.querySelectorAll('h1').length === 2)
    expect(await count('section')).toBe(1)
  })

  it('keeps focus in another field when a remote lock ends text editing', async () => {
    const doc = await editText()
    await page.evaluate(() => {
      const input = document.createElement('input')
      input.id = 'other-field'
      document.body.append(input)
      input.focus()
      window.canvasClipboardHarness.lockFrame()
    })
    await doc.waitForSelector('[contenteditable]', { hidden: true })
    await page.waitForFunction(() => document.activeElement?.tagName !== 'IFRAME')
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('other-field')
  })

  it('keeps multiple copied elements together and selects the pasted set', async () => {
    await page.evaluate(() => window.canvasClipboardHarness.pick('#card', '#other'))
    await chord('c')
    await chord('v')
    await expect.poll(() => count('section, p')).toBe(4)
    await expectPastedPair()
  })

  /* CHE-9215, CHE-9283. Picking `#other` asks the frame to locate it; the answer is a
     `doop:select-result` that FrameView turns into a probe. When the paste lands
     after the answer but before React renders that probe, the probe's effect
     picked `#other` again against the live store and collapsed the pasted pair.
     The order is forced here, in one task each: the answer for `#other` is the
     message that fires the paste.
     The frame is sandboxed, so the page sees its traffic only through a relay
     that this test installs inside it (puppeteer evaluates in the frame; the
     page and the product are untouched). The relay reports every `doop:select`
     and `__probe__` `doop:locate` the frame receives. FrameView asks for the
     `__probe__` of `#other` only once its probe is `#other`, and the only thing
     that sets that probe here is the accepted select-result; this is a fresh
     frame with no earlier `#other` probe. So that locate (and its answer),
     arriving after the paste, shows FrameView took the reply and that the
     probe's effects, the deferred pick among them, ran in the commit before it. */
  it('keeps the pasted set when the frame answers for the old primary just before the paste', async () => {
    const doc = (await (await page.$('iframe[data-doop-frame]'))!.contentFrame())!
    await doc.evaluate(() => {
      /* capturing, so the relay posts before the frame's own handler posts its answer.
         In v0.17.0 askFrameWindow assigns numeric reqIds: a doop:locate for #other received
         after the doop:select for #other is the probe's own locate (pickedKey's locate runs in an
         earlier effect before doop:select is sent). */
      let seenSelectOther = false
      window.addEventListener(
        'message',
        (ev) => {
          const m = ev.data
          if (m?.type === 'doop:select') {
            if (m.selector === '#other') seenSelectOther = true
            window.parent.postMessage({ type: 'test:frame-received', msg: m }, '*')
          } else if (m?.type === 'doop:locate' && m.selector === '#other' && seenSelectOther) {
            window.parent.postMessage({ type: 'test:frame-received', msg: m }, '*')
          }
        },
        true,
      )
    })
    const race = await page.evaluate(
      () =>
        new Promise<{
          copied: string
          stored: string | null
          replyReqId: unknown
          primaryAtReply: string | undefined
          pickedAtReply: string[]
          afterPaste: PickedRoots & { primary: string | undefined }
        }>((resolve, reject) => {
          const harness = window.canvasClipboardHarness
          const iframe = document.querySelector<HTMLIFrameElement>('iframe[data-doop-frame]')!
          const events: string[] = []
          let selectOtherReqId: number | null = null
          window.canvasClipboardEvents = events
          const copyData = new DataTransfer()
          const timer = window.setTimeout(() => reject(new Error('no select-result for #other')), 3_000)
          function onMessage(ev: MessageEvent) {
            if (ev.source !== iframe.contentWindow) return
            const data = ev.data
            if (data?.type === 'test:frame-received') {
              const m = data.msg
              if (m.type === 'doop:select' && m.selector === '#other' && typeof m.reqId === 'number')
                selectOtherReqId = m.reqId
              events.push(
                m.type === 'doop:select' ? `select-request:${m.reqId}:${m.selector}` : `probe-request:${m.selector}`,
              )
            } else if (
              data?.type === 'doop:locate-result' &&
              data.selector === '#other' &&
              selectOtherReqId !== null &&
              typeof data.reqId === 'number' &&
              data.reqId > selectOtherReqId
            ) {
              events.push(`probe-located:${data.selector}`)
            } else if (data?.type === 'doop:select-result' && data.hit?.selector === '#other') {
              if (typeof data.reqId === 'number') selectOtherReqId = data.reqId
              window.clearTimeout(timer)
              events.push(`reply:${data.reqId}`)
              const replyReqId = data.reqId
              const primaryAtReply = harness.primary()
              const pickedAtReply = harness.picked()
              const pasteData = new DataTransfer()
              pasteData.setData('text/plain', copyData.getData('text/plain'))
              document.body.dispatchEvent(
                new ClipboardEvent('paste', { clipboardData: pasteData, bubbles: true, cancelable: true }),
              )
              events.push('paste')
              resolve({
                copied: copyData.getData('text/plain'),
                stored: localStorage.getItem('doop:clipboard-token'),
                replyReqId,
                primaryAtReply,
                pickedAtReply,
                afterPaste: { ...harness.pickedRoots(), primary: harness.primary() },
              })
            }
          }
          window.addEventListener('message', onMessage)
          harness.pick('#card', '#other')
          document.body.dispatchEvent(
            new ClipboardEvent('copy', { clipboardData: copyData, bubbles: true, cancelable: true }),
          )
        }),
    )
    /* V1: the copy wrote the token the paste carries */
    expect(race.copied).toMatch(/^doop:clipboard:/)
    expect(race.stored).toBe(race.copied)
    /* V2: the frame's answer for #other is a number-keyed reply */
    expect(race.replyReqId).toEqual(expect.any(Number))
    expect(race.primaryAtReply).toBe('#other')
    expect(race.pickedAtReply).toEqual(['#card', '#other'])
    /* V3: the paste itself landed both roots and picked them, before the probe's render */
    expect(race.afterPaste.sections + race.afterPaste.paragraphs).toBe(4)
    expect(race.afterPaste.picked).toHaveLength(2)
    expectPair(race.afterPaste)
    /* V4: the frame was asked to locate `#other` as the probe, and answered, after the paste.
       Nothing located `#other` as the probe before the reply, so this probe is the one the
       reply made: FrameView accepted the reply, and its pick effect ran in that commit */
    await page.waitForFunction(
      () => {
        const events = window.canvasClipboardEvents ?? []
        return events.includes('probe-located:#other') && events.includes('probe-request:#other')
      },
      { timeout: 3_000 },
    )
    const events = await page.evaluate(() => window.canvasClipboardEvents ?? [])
    const reply = `reply:${String(race.replyReqId)}`
    /* The relay posts from inside the frame after the frame's own handler has answered, so only
       what the frame sends on its own (replies and located) is ordered against the paste. */
    const direct = events.filter((e) => e === 'paste' || e.startsWith('reply:') || e.startsWith('probe-located:'))
    expect(direct.slice(0, 3)).toEqual([reply, 'paste', 'probe-located:#other'])
    /* the reply carries the ID of the frame's first doop:select request, the one for #other;
       the requests after it are the paste's own pick, in the same order the frame got them */
    const requests = events.filter((e) => e.startsWith('select-request:'))
    expect(requests[0]).toBe(`select-request:${String(race.replyReqId)}:#other`)
    expect(requests.filter((e) => e.endsWith(':#other'))).toHaveLength(1)
    /* the pair stands after the pick effect, too */
    await expectPastedPair()
    expect(await page.evaluate(() => window.canvasClipboardHarness.picked())).toHaveLength(2)
  })

  it('copies through the element menu and pastes with the keyboard', async () => {
    await copyImage()
    const doc = (await (await page.$('iframe[data-doop-frame]'))!.contentFrame())!
    await doc.click('h1', { button: 'right' })
    await choose('Copy')
    await chord('v')
    await expect.poll(() => count('h1')).toBe(2)
    expect(uploads).toBe(0)
  })

  it('cuts the picked element and pastes it back as one undo step each', async () => {
    await page.evaluate(() => window.canvasClipboardHarness.pick('#card'))
    await chord('x')
    await expect.poll(() => count('section')).toBe(0)
    expect(await count('#other')).toBe(1)
    await page.evaluate(() => window.canvasClipboardHarness.pick('#other'))
    await chord('v')
    await expect.poll(() => count('section')).toBe(1)
    expect(await count('section h1, section button')).toBe(2)
    await page.evaluate(() => window.canvasClipboardHarness.undo())
    expect(await count('section')).toBe(0)
    await page.evaluate(() => window.canvasClipboardHarness.undo())
    expect(await count('section')).toBe(1)
  })

  it('cuts a selected frame and pastes it as a new frame', async () => {
    await clickFrameTitle()
    await chord('x')
    /* the server's broadcast removes the frame from the store; this harness
       has no room, so the delete request is what shows the cut */
    await expect.poll(() => deleted).toEqual(['f'])
    await chord('v')
    await expect.poll(() => created.length).toBe(1)
    expect(created[0]).toMatchObject({ html: HTML, width: 400, height: 300 })
  })

  it('copies a locked element on cut and leaves it in place', async () => {
    await page.evaluate((frame) => {
      window.canvasClipboardHarness.seed([
        { ...frame, html: frame.html.replace('id="card"', 'id="card" data-doop-locked="true"') },
      ])
      window.canvasClipboardHarness.pick('#card')
    }, FRAME)
    await chord('x')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('doop:clipboard:')
    expect(await count('section')).toBe(1)
  })

  it('cuts through the element menu', async () => {
    const doc = (await (await page.$('iframe[data-doop-frame]'))!.contentFrame())!
    await doc.click('h1', { button: 'right' })
    await choose('Cut')
    await expect.poll(() => count('h1')).toBe(0)
    expect(await count('section button')).toBe(1)
    await page.evaluate(() => window.canvasClipboardHarness.pick('#card'))
    await chord('v')
    await expect.poll(() => count('h1')).toBe(1)
  })

  it('cuts a frame through its menu', async () => {
    await clickFrameTitle('right')
    await choose('Cut')
    /* the server's broadcast removes the frame from the store; this harness
       has no room, so the delete request is what shows the cut */
    await expect.poll(() => deleted).toEqual(['f'])
    await chord('v')
    await expect.poll(() => created.length).toBe(1)
    expect(created[0]).toMatchObject({ html: HTML, width: 400, height: 300 })
  })

  it('keeps the element when the menu cut is denied by the clipboard', async () => {
    await page.evaluate(() =>
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true,
        value: () => Promise.reject(new DOMException('Clipboard denied', 'NotAllowedError')),
      }),
    )
    const doc = (await (await page.$('iframe[data-doop-frame]'))!.contentFrame())!
    await doc.click('h1', { button: 'right' })
    await choose('Cut')
    await page.waitForFunction(() => window.canvasClipboardHarness.notice()?.includes('Couldn’t copy'))
    expect(await count('h1')).toBe(1)
  })

  it('copies a frame through its menu and pastes with the keyboard', async () => {
    await copyImage()
    await clickFrameTitle('right')
    await choose('Copy')
    /* the menu's copy writes the clipboard asynchronously: paste once the
       token has replaced the image, or the paste lands the image instead */
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('doop:clipboard:')
    await chord('v')
    await expect.poll(() => created.length).toBe(1)
    expect(created[0]).toMatchObject({ html: HTML, width: 400, height: 300 })
    expect(uploads).toBe(0)
  })

  it('replaces an element copy with an entire frame copied through the keyboard', async () => {
    await page.evaluate(() => window.canvasClipboardHarness.pick('#card'))
    await chord('c')
    await clickFrameTitle()
    await chord('c')
    await chord('v')
    await expect.poll(() => created.length).toBe(1)
    expect(created[0]).toMatchObject({ html: HTML, width: 400, height: 300 })
    expect(await count('section')).toBe(1)
  })

  it.each(['element', 'frame'])('preserves the previous copy when the %s menu copy is denied', async (kind) => {
    await page.evaluate(() => window.canvasClipboardHarness.pick('#card'))
    await chord('c')
    await page.evaluate(() =>
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true,
        value: () => Promise.reject(new DOMException('Clipboard denied', 'NotAllowedError')),
      }),
    )
    if (kind === 'frame') await clickFrameTitle('right')
    else {
      const doc = (await (await page.$('iframe[data-doop-frame]'))!.contentFrame())!
      await doc.click('#other', { button: 'right' })
    }
    await choose('Copy')
    await page.waitForFunction(() => window.canvasClipboardHarness.notice()?.includes('Couldn’t copy'))
    await chord('v')
    await expect.poll(() => count('section')).toBe(2)
    expect(await count('#card-copy h1, #card-copy button')).toBe(2)
    expect(created).toHaveLength(0)
  })

  it('leaves native text copy and paste alone while an element is selected', async () => {
    await page.evaluate(() => {
      window.canvasClipboardHarness.pick('#card')
      const input = document.createElement('input')
      input.id = 'native-input'
      input.value = 'native text'
      document.body.append(input)
      input.focus()
      input.select()
    })
    await chord('c')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('native text')
    await page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>('#native-input')!
      input.value = ''
    })
    await chord('v')
    expect(await page.$eval('#native-input', (input) => (input as HTMLInputElement).value)).toBe('native text')
    expect(await count('section')).toBe(1)
  })

  it('copies selected paragraph text instead of the selected canvas element', async () => {
    await page.evaluate(() => {
      window.canvasClipboardHarness.pick('#card')
      const paragraph = document.createElement('p')
      paragraph.textContent = 'selected paragraph text'
      document.body.append(paragraph)
      const range = document.createRange()
      range.selectNodeContents(paragraph)
      window.getSelection()!.removeAllRanges()
      window.getSelection()!.addRange(range)
    })
    await chord('c')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('selected paragraph text')
    expect(await count('section')).toBe(1)
  })

  it('duplicates the picked element when the key arrives as uppercase D', async () => {
    await page.evaluate(() => {
      window.canvasClipboardHarness.pick('#card')
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'D',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    expect(await count('section')).toBe(2)
    expect(created).toHaveLength(0)
    expect(await page.evaluate(() => window.canvasClipboardHarness.picked())).toEqual(['#card-copy'])
  })

  it.each(['view', 'frame', 'element'] as const)('respects %s protection when pasting', async (lock) => {
    await page.evaluate(() => window.canvasClipboardHarness.pick('#card'))
    await chord('c')
    expect(await page.evaluate(() => navigator.clipboard.readText())).not.toBe('external text')
    await page.evaluate(
      ({ frame, lock }) => {
        window.canvasClipboardHarness.seed(
          [
            {
              ...frame,
              locked: lock === 'frame',
              html:
                lock === 'element' ? frame.html.replace('id="card"', 'id="card" data-doop-locked="true"') : frame.html,
            },
          ],
          lock === 'view' ? 'view' : 'edit',
        )
        window.canvasClipboardHarness.pick('#card')
      },
      { frame: FRAME, lock },
    )
    await chord('v')
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    )
    expect(await count('section')).toBe(1)
    expect(created).toHaveLength(0)
    expect(uploads).toBe(0)
  })
})
