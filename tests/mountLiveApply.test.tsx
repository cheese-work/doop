// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { MountSourceEditor } from '../src/components/MountInspector'
import { mountSourceKey, useMountDrafts } from '../src/lib/mountDrafts'
import {
  applyMountMessage,
  emptyMountState,
  registerMountWindow,
  resetMountBridgeForTests,
  resetMountForReload,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* RC-436: what is typed in the Code tab is applied by itself, one request at a time. */
describe('live apply of a mounted file', () => {
  let root: Root
  let container: HTMLDivElement
  const post = vi.fn()
  const sent = () =>
    post.mock.calls
      .map((c) => c[0] as { type: string; reqId: string; content: string; baseSha256: string })
      .filter((m) => m.type === 'host:applySource')
  const q = <E extends Element = HTMLElement>(id: string) => container.querySelector<E>(`[data-testid="${id}"]`)
  const area = () => q<HTMLTextAreaElement>('mount-source-editor')!
  const status = () => q('mount-source-status')!.textContent
  const draft = () => useMountDrafts.getState().sources[mountSourceKey('f1', 'a.kt')]
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area(), value)
      area().dispatchEvent(new Event('input', { bubbles: true }))
    })
  const compose = (kind: 'compositionstart' | 'compositionend') =>
    act(async () => void area().dispatchEvent(new CompositionEvent(kind, { bubbles: true })))
  const file = (over: Record<string, unknown> = {}) => ({
    filePath: 'a.kt',
    language: 'text',
    content: 'v0',
    highlightLine: null,
    sha256: 'h0',
    readOnly: false,
    ...over,
  })
  const applied = (sha256: string) =>
    act(async () =>
      applyMountMessage('f1', { type: 'mount:sourceApplied', reqId: sent().at(-1)!.reqId, filePath: 'a.kt', sha256 }),
    )
  const refuse = () =>
    act(async () =>
      applyMountMessage('f1', {
        type: 'mount:sourceError',
        reqId: sent().at(-1)!.reqId,
        filePath: 'a.kt',
        message: 'line 1: a value is missing here',
      }),
    )
  const render = async (over: Record<string, unknown> = {}) => {
    useStore.setState({
      mountFrames: { f1: { ...emptyMountState('https://x.test'), ready: true, source: file(over) } },
    })
    await act(async () =>
      root.render(
        <TooltipProvider>
          <MountSourceEditor frameId="f1" />
        </TooltipProvider>,
      ),
    )
  }

  beforeEach(() => {
    vi.useFakeTimers()
    resetMountBridgeForTests()
    post.mockReset()
    registerMountWindow('f1', { postMessage: post } as unknown as Window)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    useMountDrafts.getState().reset()
    vi.useRealTimers()
  })

  it('sends the latest text after a pause, then one request at a time, and typing back applies too', async () => {
    await render()
    await type('v1')
    await wait(100)
    await type('v12')
    await wait(149)
    expect(sent()).toHaveLength(0)
    await wait(1)
    expect(sent()).toMatchObject([{ content: 'v12', baseSha256: 'h0' }])
    expect(q('mount-source-apply')).toBeNull()

    await type('v123')
    await wait(500)
    await type('v0')
    await wait(500)
    expect(sent()).toHaveLength(1)
    await applied('h1')
    expect(sent().at(-1)).toMatchObject({ content: 'v0', baseSha256: 'h1' })
    await applied('h2')
    expect(sent()).toHaveLength(2)
    expect(draft()).toBeUndefined()
    expect(area().value).toBe('v0')
    expect(status()).toBe('Applied')
  })

  it('keeps a refused text, says why only once typing pauses, and does not send it again', async () => {
    await render()
    await type('v =')
    await wait(150)
    await refuse()
    expect(status()).toBe('Unsent edits')
    await wait(800)
    expect(status()).toContain('a value is missing here')
    expect(draft()).toBe('v =')
    expect(q('mount-source-apply')).not.toBeNull()

    await type('v = 1')
    expect(status()).toBe('Unsent edits')
    await wait(150)
    await refuse()
    await type('v =')
    await wait(2000)
    expect(sent()).toHaveLength(2)
    expect(status()).toContain('a value is missing here')
  })

  it('a refusal of text already typed past is not shown; the newer text goes', async () => {
    await render()
    await type('v =')
    await wait(150)
    await type('v = 2')
    await wait(150)
    await refuse()
    expect(sent().at(-1)).toMatchObject({ content: 'v = 2' })
    await wait(2000)
    expect(status()).not.toContain('missing')
  })

  it('sends nothing during an IME composition, and sends when it ends', async () => {
    await render()
    await type('tie')
    await compose('compositionstart')
    await type('tiê')
    await wait(1000)
    expect(sent()).toHaveLength(0)
    await compose('compositionend')
    await wait(150)
    expect(sent()).toMatchObject([{ content: 'tiê' }])
  })

  it('a restored draft waits for Apply, and a read-only file is never sent', async () => {
    useMountDrafts.getState().setSourceDraft('f1', 'a.kt', 'restored')
    await render()
    await wait(2000)
    expect(sent()).toHaveLength(0)
    await act(async () => q('mount-source-apply')!.click())
    expect(sent()).toMatchObject([{ content: 'restored' }])

    post.mockReset()
    await render({ readOnly: true })
    await type('nope')
    await wait(2000)
    expect(sent()).toHaveLength(0)
    expect(q('mount-source-apply')).toBeNull()
  })

  it('another file or a reload cancels the pending send and leaves the draft to Apply', async () => {
    await render()
    await type('v1')
    await act(async () => applyMountMessage('f1', { type: 'mount:source', ...file({ filePath: 'b.kt' }) }))
    await wait(2000)
    await act(async () => applyMountMessage('f1', { type: 'mount:source', ...file() }))
    await wait(2000)
    expect(sent()).toHaveLength(0)
    expect(q('mount-source-apply')).not.toBeNull()

    await type('v2')
    await act(async () => resetMountForReload('f1'))
    await wait(2000)
    expect(sent()).toHaveLength(0)
    expect(draft()).toBe('v2')
  })

  it('RC-199: a failed render is not remembered against the text, so typing it again sends it again', async () => {
    await render()
    await type('v1')
    await wait(150)
    await act(async () =>
      applyMountMessage('f1', {
        type: 'mount:sourceError',
        reqId: sent().at(-1)!.reqId,
        filePath: 'a.kt',
        code: 'RENDER_FAILED',
        message: 'did not draw',
      }),
    )
    expect(status()).toBe('did not draw')
    /* the mount answers the read of its rolled-back source */
    const asked = post.mock.calls.at(-1)![0] as { type: string; reqId: string }
    expect(asked.type).toBe('host:requestSource')
    await act(async () => applyMountMessage('f1', { type: 'mount:source', reqId: asked.reqId, ...file() }))
    await type('v0')
    await wait(1000)
    await type('v1')
    await wait(1000)
    expect(sent()).toHaveLength(2)
    expect(sent().at(-1)).toMatchObject({ content: 'v1', baseSha256: 'h0' })
  })

  it('RC-199: Reset stops the pending send, so its own confirmation still holds; typing closes it', async () => {
    useStore.setState({ currentId: 'c1', canEdit: true } as never)
    await render({ modified: true })
    await type('v1')
    await act(async () => q('mount-source-reset')!.click())
    await wait(2000)
    expect(sent()).toHaveLength(0)
    await act(async () => q('mount-source-reset-confirm')!.click())
    expect(post.mock.calls.map((c) => (c[0] as { type: string }).type)).toContain('host:reset')

    post.mockReset()
    await render({ modified: true })
    await act(async () => q('mount-source-reset')!.click())
    await type('v2')
    expect(q('mount-source-reset-confirm')).toBeNull()
  })
})
