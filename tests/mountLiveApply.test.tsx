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
  const openEditor = () =>
    act(async () =>
      root.render(
        <TooltipProvider>
          <MountSourceEditor frameId="f1" />
        </TooltipProvider>,
      ),
    )
  const closeEditor = () => act(async () => root.render(null))
  const open = (over: Record<string, unknown> = {}) =>
    act(async () => applyMountMessage('f1', { type: 'mount:source', ...file(over) }))
  const render = async (over: Record<string, unknown> = {}) => {
    useStore.setState({
      mountFrames: { f1: { ...emptyMountState('https://x.test'), ready: true, source: file(over) } },
    })
    await openEditor()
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

  const escape = () =>
    act(async () => void area().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))

  it('Esc with a send out does not bring the text back, and puts the mount back to the text before it', async () => {
    await render()
    await type('v1')
    await wait(150)
    await type('v12')
    await escape()
    expect(area().value).toBe('v0')
    await wait(500)
    await applied('h1')
    expect(area().value).toBe('v0')
    expect(sent().at(-1)).toMatchObject({ content: 'v0', baseSha256: 'h1' })
    await applied('h2')
    expect(sent()).toHaveLength(2)
    expect(area().value).toBe('v0')
    expect(draft()).toBeUndefined()
    expect(status()).toBe('Applied')
  })

  it('a second Esc before the restore goes out does not bring the text back', async () => {
    await render()
    await type('v1')
    await wait(150)
    await escape()
    await applied('h1')
    await escape()
    await wait(150)
    expect(area().value).toBe('v0')
    expect(sent().at(-1)).toMatchObject({ content: 'v0', baseSha256: 'h1' })
    await applied('h2')
    expect(draft()).toBeUndefined()
    expect(area().value).toBe('v0')
  })

  it('a second Esc while the restore is out sends nothing more', async () => {
    await render()
    await type('v1')
    await wait(150)
    await escape()
    await applied('h1')
    await wait(150)
    await escape()
    await applied('h2')
    await wait(2000)
    expect(sent()).toHaveLength(2)
    expect(draft()).toBeUndefined()
    expect(area().value).toBe('v0')
  })

  it('Esc on text typed over a waiting restore goes back to the same text', async () => {
    await render()
    await type('v1')
    await wait(150)
    await escape()
    await applied('h1')
    await type('v2')
    await wait(150)
    await escape()
    expect(area().value).toBe('v0')
    await applied('h2')
    await wait(150)
    expect(sent().at(-1)).toMatchObject({ content: 'v0', baseSha256: 'h2' })
    await applied('h3')

    /* confirmed: a later edit is discarded to the text before that edit */
    await type('v4')
    await wait(150)
    await applied('h4')
    await type('v5')
    await escape()
    await wait(2000)
    expect(area().value).toBe('v4')
    expect(sent()).toHaveLength(4)
  })

  it('when the mount refuses the restore, Esc shows what the mount runs', async () => {
    await render()
    await type('v1')
    await wait(150)
    await escape()
    await applied('h1')
    await wait(150)
    await refuse()
    expect(draft()).toBe('v0')
    await escape()
    await wait(2000)
    expect(area().value).toBe('v1')
    expect(sent()).toHaveLength(2)
  })

  it('a reload while an Esc waits leaves nothing unsent', async () => {
    await render()
    await type('v1')
    await wait(150)
    await escape()
    await act(async () => resetMountForReload('f1'))
    await wait(2000)
    expect(sent()).toHaveLength(1)
    expect(draft()).toBeUndefined()
  })

  it('closing the editor after Esc still puts the mount back', async () => {
    await render()
    await type('v1')
    await wait(150)
    await escape()
    await act(async () => root.render(null))
    await wait(500)
    await applied('h1')
    expect(sent().at(-1)).toMatchObject({ content: 'v0', baseSha256: 'h1' })
    await applied('h2')
    expect(draft()).toBeUndefined()
  })

  it('closing the editor on plain unsent text sends nothing', async () => {
    await render()
    await type('v1')
    await act(async () => root.render(null))
    await wait(2000)
    expect(sent()).toHaveLength(0)
    expect(draft()).toBe('v1')
  })

  it('Esc with a send out that is then refused leaves clean source and no error', async () => {
    await render()
    await type('v =')
    await wait(150)
    await escape()
    await refuse()
    await wait(2000)
    expect(sent()).toHaveLength(1)
    expect(area().value).toBe('v0')
    expect(draft()).toBeUndefined()
    expect(status()).not.toContain('missing')
  })

  it.each([
    ['another', 'h0'],
    ['an unknown', undefined],
  ])('a draft typed on %s digest is not sent by the next key, only by Apply', async (_, typedOn) => {
    useMountDrafts
      .getState()
      .setSourceDraft('f1', 'a.kt', 'old draft', typedOn ? { content: 'v0', sha256: typedOn } : undefined)
    await render({ content: 'new build', sha256: 'h9' })
    await type('old draft!')
    await wait(2000)
    expect(sent()).toHaveLength(0)
    await act(async () => q('mount-source-apply')!.click())
    expect(sent()).toMatchObject([{ content: 'old draft!', baseSha256: 'h9' }])
    /* applied on purpose: typing goes live again */
    await type('old draft!?')
    await applied('h10')
    await wait(150)
    expect(sent().at(-1)).toMatchObject({ content: 'old draft!?', baseSha256: 'h10' })
  })

  it('a refusal whose text was discarded before the pause ended is not shown', async () => {
    await render()
    await type('v =')
    await wait(150)
    await refuse()
    await escape()
    await wait(800)
    expect(status()).not.toContain('missing')
  })

  it('keeps only the last few refused texts', async () => {
    await render()
    for (let i = 0; i < 6; i++) {
      await type(`bad ${i}`)
      await wait(150)
      await refuse()
    }
    await type('bad 1')
    await wait(150)
    expect(sent()).toHaveLength(6)
    await type('bad 0')
    await wait(150)
    expect(sent()).toHaveLength(7)
  })

  it('an apply answered after the editor moved to another file leaves that file alone', async () => {
    await render()
    await type('v1')
    await wait(150)
    await type('v12')
    await act(async () => applyMountMessage('f1', { type: 'mount:source', ...file({ filePath: 'b.kt' }) }))
    await applied('h1')
    await wait(2000)
    expect(sent()).toHaveLength(1)
    expect(area().value).toBe('v0')
    expect(useStore.getState().mountFrames.f1!.source).toMatchObject({ filePath: 'b.kt', sha256: 'h0' })
    expect(draft()).toBe('v12')

    /* back on the file: what was typed on top of the applied text still goes live */
    await act(async () => applyMountMessage('f1', { type: 'mount:source', ...file({ content: 'v1', sha256: 'h1' }) }))
    await type('v123')
    await wait(150)
    expect(sent().at(-1)).toMatchObject({ content: 'v123', baseSha256: 'h1' })
  })

  /* the Code tab closes on an Esc still waiting, and the selection moves to a layer of b.kt */
  const escThenOtherFile = async () => {
    await render()
    await type('v1')
    await wait(150)
    await escape()
    await closeEditor()
    await open({ filePath: 'b.kt', content: 'b0', sha256: 'hb' })
  }
  const draftB = () => useMountDrafts.getState().sources[mountSourceKey('f1', 'b.kt')]

  it('Esc in another file never puts the first file there, with nothing typed in it', async () => {
    await escThenOtherFile()
    await applied('h1')
    await openEditor()
    await escape()
    await wait(2000)
    expect(sent()).toHaveLength(1)
    expect(draftB()).toBeUndefined()
    expect(area().value).toBe('b0')
  })

  it('Esc in another file with an edit of its own goes back to the text of that file', async () => {
    await escThenOtherFile()
    await applied('h1')
    await openEditor()
    await type('b1')
    await wait(150)
    expect(sent().at(-1)).toMatchObject({ content: 'b1', baseSha256: 'hb' })
    await escape()
    expect(area().value).toBe('b0')
    expect(draftB()).toBe('b0')
  })

  it.each([
    ['nothing typed', false],
    ['an edit', true],
  ])('back on the first file after %s in another, the text Esc kept waits for Apply', async (_, typed) => {
    await escThenOtherFile()
    await applied('h1')
    await openEditor()
    if (typed) await type('b1')
    await open({ content: 'v1', sha256: 'h1' })
    await wait(2000)
    expect(sent()).toHaveLength(1)
    expect(area().value).toBe('v0')
    expect(draftB()).toBe(typed ? 'b1' : undefined)
    await act(async () => q('mount-source-apply')!.click())
    expect(sent().at(-1)).toMatchObject({ content: 'v0', baseSha256: 'h1' })
    await applied('h2')
    expect(draft()).toBeUndefined()
    expect(status()).toBe('Applied')
  })

  it('back on the first file before the mount answers, the text Esc kept waits for Apply', async () => {
    await escThenOtherFile()
    await open()
    await openEditor()
    await applied('h1')
    await wait(2000)
    expect(sent()).toHaveLength(1)
    expect(area().value).toBe('v0')
    expect(q('mount-source-apply')).not.toBeNull()
    await escape()
    expect(area().value).toBe('v1')
    expect(draft()).toBeUndefined()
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

  /* the two meet: a failed render (RC-199) under an Esc, or under more typing (RC-436) */
  const drewNothing = () =>
    act(async () =>
      applyMountMessage('f1', {
        type: 'mount:sourceError',
        reqId: sent().at(-1)!.reqId,
        filePath: 'a.kt',
        code: 'RENDER_FAILED',
        message: 'did not draw',
      }),
    )
  const readBack = (over: Record<string, unknown> = {}) => {
    const asked = post.mock.calls.map((c) => c[0] as { type: string; reqId: string })
    const reqId = asked.filter((m) => m.type === 'host:requestSource').at(-1)!.reqId
    return act(async () => applyMountMessage('f1', { type: 'mount:source', reqId, ...file(over) }))
  }

  it('Esc on a send that then does not draw sends nothing more and leaves nothing unsent', async () => {
    await render()
    await type('v1')
    await wait(150)
    await escape()
    await wait(500)
    await drewNothing()
    await readBack()
    await wait(2000)
    expect(sent()).toHaveLength(1)
    expect(draft()).toBeUndefined()
    expect(area().value).toBe('v0')
  })

  /* the draft's digest is the new one (the read's text was unsent) or still the old one (more was typed first) */
  it.each([false, true])('typed during the read of a rollback goes on its digest (typed first: %s)', async (more) => {
    await render()
    await type('v1')
    await wait(150)
    if (more) await type('v12')
    /* the file as read while that send was out: the text that will not draw */
    await open({ content: 'v1', sha256: 'h1' })
    await drewNothing()
    await type('v123')
    await wait(500)
    expect(sent()).toHaveLength(1)
    await readBack()
    expect(sent().at(-1)).toMatchObject({ content: 'v123', baseSha256: 'h0' })
  })

  it('a text Esc was putting back that does not draw is given up, so Esc still drops the edit', async () => {
    await render()
    await type('v1')
    await wait(150)
    await escape()
    await wait(500)
    await applied('h1')
    expect(sent().at(-1)).toMatchObject({ content: 'v0', baseSha256: 'h1' })
    await drewNothing()
    await readBack({ content: 'v1', sha256: 'h1' })
    expect(draft()).toBe('v0')
    await escape()
    expect(draft()).toBeUndefined()
    expect(area().value).toBe('v1')
  })
})
