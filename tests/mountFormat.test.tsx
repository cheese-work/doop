// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MountSourceEditor } from '../src/components/MountInspector'
import { useMountDrafts } from '../src/lib/mountDrafts'
import {
  MOUNT_PROTOCOL,
  applyMountMessage,
  emptyMountState,
  parseMountMessage,
  registerMountWindow,
  resetMountBridgeForTests,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* RC-524: the Code tab shows Kotlin formatted by the mount host; what is typed over it applies itself
 * (RC-436) as changed statements alone. */
const ORIGINAL = 'fun A() {\n    Text(title, color = red)\n    Box(  Modifier )\n}\n'
const FORMATTED = 'fun A() {\n    Text(\n        title,\n        color = red,\n    )\n    Box(Modifier)\n}\n'

/** A formatter that only knows these two layouts, edited or not. */
const fakeFormat = (content: string) =>
  content
    .replace(/Text\((\w+), color = (\w+)\)/, 'Text(\n        $1,\n        color = $2,\n    )')
    .replace('(  Modifier )', '(Modifier)')

describe('Kotlin formatted in the Code tab', () => {
  let root: Root
  let container: HTMLDivElement
  let asked: Array<{ app: string; path: string; content: string }> = []
  let up = true
  let files = 0
  const post = vi.fn()
  /* a test sets this to keep the host from answering until it says so */
  let gate: Promise<void> | null = null

  beforeEach(() => {
    asked = []
    up = true
    gate = null
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as (typeof asked)[number]
      asked.push(body)
      await gate
      return up ? Response.json({ ok: true, content: fakeFormat(body.content) }) : Response.json({}, { status: 503 })
    })
    resetMountBridgeForTests()
    post.mockReset()
    registerMountWindow('f1', { postMessage: post } as unknown as Window)
    useStore.setState({
      mountFrames: {
        f1: { ...emptyMountState('/api/mounts/apps/demo/main/index.html'), ready: true, revision: 1 },
      },
    })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    useMountDrafts.getState().reset()
    vi.unstubAllGlobals()
  })

  /* a file of its own per test, so no answer is remembered from another */
  async function open(content = ORIGINAL) {
    const filePath = `ui/Screen${++files}.kt`
    await act(async () => {
      applyMountMessage(
        'f1',
        parseMountMessage({
          protocol: MOUNT_PROTOCOL,
          type: 'mount:source',
          filePath,
          language: 'kotlin',
          content,
          sha256: 'sha-0',
          readOnly: false,
          highlightLine: 3,
        })!,
      )
      root.render(<MountSourceEditor frameId="f1" />)
    })
    return filePath
  }
  const editor = () => container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor(), value)
      editor().dispatchEvent(new Event('input', { bubbles: true }))
    })
  const click = () =>
    act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mount-source-apply"]')!.click()
    })
  /* past the pause after which typing applies itself */
  const pause = () => act(() => new Promise<void>((done) => setTimeout(done, 200)))
  const messages = () =>
    post.mock.calls
      .map((c) => c[0] as { type: string; reqId: string; content: string; baseSha256: string })
      .filter((m) => m.type === 'host:applySource')
  const written = () => messages().map((m) => m.content)
  const confirm = (filePath: string, sha256: string) =>
    act(async () =>
      applyMountMessage('f1', { type: 'mount:sourceApplied', reqId: messages().at(-1)!.reqId, filePath, sha256 }),
    )
  const BLUE = FORMATTED.replace('color = red', 'color = blue')
  const BLUE_FILE = 'fun A() {\n    Text(\n        title,\n        color = blue,\n    )\n    Box(  Modifier )\n}\n'

  it('shows the file formatted, with the highlighted line where the call moved to', async () => {
    const path = await open()
    expect(asked).toEqual([{ app: 'demo', path, content: ORIGINAL }])
    expect(editor().value).toBe(FORMATTED)
    expect(container.querySelector('[data-testid="mount-source-highlight"]')?.getAttribute('data-line')).toBe('6')
  })

  it('showing the file formatted is no draft and sends nothing', async () => {
    await open()
    await pause()
    expect(useMountDrafts.getState().sources).toEqual({})
    expect(written()).toEqual([])
    expect(container.querySelector('[data-testid="mount-source-apply"]')).toBeNull()
  })

  it('applies a typed edit as the changed statement alone, and the editor text does not move', async () => {
    const path = await open()
    await type(BLUE)
    await pause()
    expect(written()).toEqual([BLUE_FILE])
    await confirm(path, 'sha-1')
    expect(useStore.getState().mountFrames.f1?.source?.content).toBe(BLUE_FILE)
    expect(editor().value).toBe(BLUE)
    expect(useMountDrafts.getState().sources).toEqual({})

    /* the next edit goes on top of those bytes */
    await type(BLUE.replace('color = blue', 'color = green'))
    await pause()
    expect(messages().at(-1)).toMatchObject({
      content: BLUE_FILE.replace('color = blue', 'color = green'),
      baseSha256: 'sha-1',
    })
  })

  it('a draft typed on another digest waits for Apply, which writes the changed statement alone', async () => {
    const path = `ui/Screen${files + 1}.kt`
    useMountDrafts.getState().setSourceDraft('f1', path, BLUE, { content: FORMATTED, sha256: 'sha-old' })
    await open()
    await pause()
    expect(written()).toEqual([])
    await click()
    expect(written()).toEqual([BLUE_FILE])
  })

  it('typing back to what is shown leaves nothing unsent', async () => {
    await open()
    await type(`${FORMATTED}x`)
    await type(FORMATTED)
    await pause()
    expect(useMountDrafts.getState().sources).toEqual({})
    expect(written()).toEqual([])
  })

  it('does not write a layout-only edit, and keeps it in the editor', async () => {
    await open()
    await type(`${FORMATTED}\n`)
    await pause()
    expect(written()).toEqual([])
    expect(editor().value).toBe(`${FORMATTED}\n`)
  })

  const SKIPPED = 'fun A() {\n    return\n    println("side effect")\n}\n'
  const RUN = 'fun A() {\n    return println("side effect")\n}\n'

  it.each([
    ['joined onto return', SKIPPED, RUN],
    ['split off return', RUN, SKIPPED],
  ])('writes a call %s: the line break is code', async (_, file, changed) => {
    await open(file)
    await type(changed)
    await pause()
    expect(written()).toEqual([changed])
  })

  it('Esc while the host is formatting sends nothing', async () => {
    await open()
    let release = () => {}
    gate = new Promise((done) => (release = done))
    await type(BLUE)
    await pause()
    await act(async () => {
      editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await act(async () => release())
    await pause()
    expect(written()).toEqual([])
    expect(useMountDrafts.getState().sources).toEqual({})
    expect(editor().value).toBe(FORMATTED)
  })

  it('with no formatter, shows the file as it is and writes the draft as typed', async () => {
    up = false
    await open()
    expect(editor().value).toBe(ORIGINAL)
    await type(ORIGINAL.replace('red', 'blue'))
    await pause()
    expect(written()).toEqual([ORIGINAL.replace('red', 'blue')])
  })
})
