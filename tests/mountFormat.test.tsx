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

/* RC-524: the Code tab shows Kotlin formatted by the mount host; Apply writes changed statements alone. */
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

  beforeEach(() => {
    asked = []
    up = true
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as (typeof asked)[number]
      asked.push(body)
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
  async function open() {
    const filePath = `ui/Screen${++files}.kt`
    await act(async () => {
      applyMountMessage(
        'f1',
        parseMountMessage({
          protocol: MOUNT_PROTOCOL,
          type: 'mount:source',
          filePath,
          language: 'kotlin',
          content: ORIGINAL,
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
  const apply = () =>
    act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mount-source-apply"]')!.click()
    })
  const written = () =>
    post.mock.calls
      .map((c) => c[0] as { type: string; content?: string })
      .filter((m) => m.type === 'host:applySource')
      .map((m) => m.content)

  it('shows the file formatted, with the highlighted line where the call moved to', async () => {
    const path = await open()
    expect(asked).toEqual([{ app: 'demo', path, content: ORIGINAL }])
    expect(editor().value).toBe(FORMATTED)
    expect(container.querySelector('[data-testid="mount-source-highlight"]')?.getAttribute('data-line')).toBe('6')
  })

  it('writes the edited statement formatted and leaves every other byte', async () => {
    await open()
    await type(FORMATTED.replace('color = red', 'color = blue'))
    await apply()
    expect(written()).toEqual([
      'fun A() {\n    Text(\n        title,\n        color = blue,\n    )\n    Box(  Modifier )\n}\n',
    ])
  })

  it('typing back to what is shown leaves nothing unsent', async () => {
    await open()
    await type(`${FORMATTED}x`)
    await type(FORMATTED)
    expect(useMountDrafts.getState().sources).toEqual({})
  })

  it('with no formatter, shows the file as it is and writes the draft as typed', async () => {
    up = false
    await open()
    expect(editor().value).toBe(ORIGINAL)
    await type(ORIGINAL.replace('red', 'blue'))
    await apply()
    expect(written()).toEqual([ORIGINAL.replace('red', 'blue')])
  })
})
