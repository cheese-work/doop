// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { MountInspector } from '../src/components/MountInspector'
import { useMountDrafts } from '../src/lib/mountDrafts'
import {
  MOUNT_PROTOCOL,
  applyMountMessage,
  applyMountSource,
  emptyMountState,
  parseMountMessage,
  registerMountWindow,
  resetMountBridgeForTests,
  type MountNode,
  type MountToHost,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* RC-59: a selected layer's Code view shows its whole owning call, and only for that layer and that text. */
const node = (id: string): MountNode => ({
  id,
  name: id.split('.').at(-1)!,
  kind: 'scope',
  bounds: { x: 0, y: 0, width: 10, height: 10 },
  ownership: 'LOCAL',
  usedInCount: 1,
  props: {},
  children: [],
})
const CONTENT = Array.from({ length: 200 }, (_, k) => `line ${k + 1}`).join('\n')
type SourceReply = Extract<MountToHost, { type: 'mount:source' }>
const reply = (over: Record<string, unknown>) =>
  parseMountMessage({
    protocol: MOUNT_PROTOCOL,
    type: 'mount:source',
    filePath: 'DailyCheckinScreen.kt',
    language: 'kotlin',
    content: CONTENT,
    sha256: 'sha-1',
    readOnly: true,
    highlightLine: 162,
    highlightRange: { startLine: 162, startColumn: 5, endLine: 173, endColumn: 5 },
    ...over,
  }) as SourceReply

describe('RC-59 Code highlights the selected layer’s owning call', () => {
  let root: Root
  let container: HTMLDivElement
  const post = vi.fn()
  const asked = () =>
    post.mock.calls
      .map((c) => c[0] as { type: string; reqId?: string; nodeId?: string })
      .filter((m) => m.type === 'host:requestSource')
  const select = (id: string) => applyMountMessage('f1', { type: 'mount:selection', nodeId: id, node: node(id) })
  const q = <E extends Element = Element>(sel: string) => container.querySelector<E>(sel)
  const band = () => q('[data-testid="mount-source-highlight"]')

  beforeEach(() => {
    resetMountBridgeForTests()
    post.mockReset()
    registerMountWindow('f1', { postMessage: post } as unknown as Window)
    useStore.setState({
      mountFrames: {
        f1: {
          ...emptyMountState('https://x.test'),
          ready: true,
          revision: 1,
          nodes: [node('DailyCheckin.D3'), node('DailyCheckin.D7')],
        },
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
  })

  const render = () =>
    act(async () =>
      root.render(
        <TooltipProvider>
          <MountInspector frameId="f1" nodeId="DailyCheckin.D7" onClose={() => {}} tab="code" onTabChange={() => {}} />
        </TooltipProvider>,
      ),
    )

  it('parses the range, the node and the request a reply answers; a malformed range is dropped', () => {
    expect(reply({ reqId: 'r1', nodeId: 'DailyCheckin.D3' })).toMatchObject({
      reqId: 'r1',
      nodeId: 'DailyCheckin.D3',
      highlightRange: { startLine: 162, startColumn: 5, endLine: 173, endColumn: 5 },
    })
    expect(
      reply({ highlightRange: { startLine: 9, startColumn: 1, endLine: 3, endColumn: 1 } }).highlightRange,
    ).toBeNull()
    expect(reply({ highlightRange: 'x' }).highlightRange).toBeNull()
  })

  it('a late answer for an earlier selection never replaces the current one', async () => {
    await render()
    await act(async () => select('DailyCheckin.D3'))
    await act(async () => select('DailyCheckin.D7'))
    const last = (id: string) =>
      asked()
        .filter((m) => m.nodeId === id)
        .at(-1)
    const [d3, d7] = [last('DailyCheckin.D3'), last('DailyCheckin.D7')]
    expect(asked().at(-1)).toBe(d7)
    expect(d3?.reqId).toBeTruthy()
    expect(d7?.reqId).not.toBe(d3?.reqId)
    /* the replies arrive out of order: D7, then the stale D3 */
    await act(async () => applyMountMessage('f1', reply({ reqId: d7!.reqId, nodeId: 'DailyCheckin.D7' })))
    await act(async () =>
      applyMountMessage(
        'f1',
        reply({ reqId: d3!.reqId, nodeId: 'DailyCheckin.D3', highlightRange: null, highlightLine: 3 }),
      ),
    )
    expect(useStore.getState().mountFrames.f1!.source).toMatchObject({ nodeId: 'DailyCheckin.D7' })
    /* the whole call is lit, the gutter marks every line of it, and the header names the layer and its lines */
    expect(band()?.getAttribute('data-start')).toBe('162')
    expect(band()?.getAttribute('data-end')).toBe('173')
    const active = [...container.querySelectorAll('[data-testid="mount-source-line-number"][data-active]')].map(
      (el) => el.textContent,
    )
    expect(active).toEqual(Array.from({ length: 12 }, (_, k) => String(162 + k)))
    expect(q('[data-testid="mount-source-path"]')?.textContent).toBe('DailyCheckinScreen.kt:162–173')
    expect(q('[data-testid="mount-source-node"]')?.textContent).toBe('D7')
    /* copy keeps the file text exactly; the band is an overlay */
    expect(q<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!.value).toBe(CONTENT)
  })

  it('an answer for another layer, or for text the editor no longer shows, highlights nothing', async () => {
    await render()
    await act(async () => select('DailyCheckin.D7'))
    /* a mount that does not echo request ids: the node still has to match */
    await act(async () => applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D3' })))
    expect(band()).toBeNull()
    await act(async () => applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D7' })))
    expect(band()).not.toBeNull()
    /* selecting another layer drops the old layer's band before its own answer arrives */
    await act(async () => select('DailyCheckin.D3'))
    expect(band()).toBeNull()
    await act(async () => applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D3' })))
    expect(band()).not.toBeNull()
    /* an unsent edit shifts the lines, so the mapped range would be stale */
    await act(async () =>
      useMountDrafts.getState().setSourceDraft('f1', 'DailyCheckinScreen.kt', `inserted\n${CONTENT}`),
    )
    expect(band()).toBeNull()
    /* an unproven source (no line) shows the file without any band */
    await act(async () => useMountDrafts.getState().reset())
    await act(async () =>
      applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D3', highlightLine: null, highlightRange: null })),
    )
    expect(band()).toBeNull()
  })

  it('keeps the reader’s scroll when the same layer is answered again, and brings a newly selected layer into view', async () => {
    await render()
    await act(async () => select('DailyCheckin.D7'))
    await act(async () => applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D7' })))
    const area = q<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    expect(area.scrollTop).toBe((162 - 3) * 16)
    area.scrollTop = 40
    /* a rebuilt page answers for the same layer again: the reader stays where they scrolled */
    await act(async () => applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D7', sha256: 'sha-2' })))
    expect(area.scrollTop).toBe(40)
    await act(async () => select('DailyCheckin.D3'))
    await act(async () => applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D3' })))
    expect(area.scrollTop).toBe((162 - 3) * 16)
    expect(q('[data-testid="mount-source-node"]')?.textContent).toBe('D3')
  })

  /* RC-59 review round 1 (ReviewMan, erus#109 cca06ef / doop#267 49274c7) */
  it('an answer about no layer (an unknown node falls back to line 1) lights nothing for the selection', async () => {
    await render()
    await act(async () => select('DailyCheckin.D7'))
    await act(async () =>
      applyMountMessage(
        'f1',
        reply({ nodeId: null, highlightLine: 1, highlightRange: null, reqId: asked().at(-1)!.reqId }),
      ),
    )
    expect(band()).toBeNull()
    expect(q('[data-testid="mount-source-node"]')).toBeNull()
  })

  it('a caret placed for one layer does not hide the next layer’s range when both share a span', async () => {
    await render()
    await act(async () => select('DailyCheckin.D7'))
    await act(async () => applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D7' })))
    const area = q<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    await act(async () => {
      area.selectionStart = area.selectionEnd = CONTENT.indexOf('line 50\n')
      area.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(band()?.getAttribute('data-start')).toBe('50')
    await act(async () => select('DailyCheckin.D3'))
    await act(async () => applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D3' })))
    expect([band()?.getAttribute('data-start'), band()?.getAttribute('data-end')]).toEqual(['162', '173'])
    expect(q('[data-testid="mount-source-node"]')?.textContent).toBe('D3')
    /* round 2: going back to D7 shows D7's call, not the caret left there before */
    await act(async () => select('DailyCheckin.D7'))
    await act(async () => applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D7' })))
    expect([band()?.getAttribute('data-start'), band()?.getAttribute('data-end')]).toEqual(['162', '173'])
    expect(q('[data-testid="mount-source-node"]')?.textContent).toBe('D7')
    expect(q('[data-testid="mount-source-path"]')?.textContent).toBe('DailyCheckinScreen.kt:162–173')
  })

  it('a caret is dropped when another file opens, so reopening the first never brings it back', async () => {
    await render()
    await act(async () => select('DailyCheckin.D7'))
    await act(async () => applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D7' })))
    const area = q<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    await act(async () => {
      area.selectionStart = area.selectionEnd = CONTENT.indexOf('line 50\n')
      area.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D7', filePath: 'Other.kt' })))
    await act(async () => applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D7' })))
    expect([band()?.getAttribute('data-start'), band()?.getAttribute('data-end')]).toEqual(['162', '173'])
  })

  it('an applied edit that changes the file drops the range mapped on the old text', async () => {
    await render()
    await act(async () => select('DailyCheckin.D7'))
    await act(async () => applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D7', readOnly: false })))
    expect(band()).not.toBeNull()
    const edited = `inserted\n${CONTENT}`
    await act(async () => useMountDrafts.getState().setSourceDraft('f1', 'DailyCheckinScreen.kt', edited))
    expect(applyMountSource('f1', edited)).toBe(true)
    const apply = post.mock.calls
      .map((c) => c[0] as { type: string; reqId: string })
      .find((m) => m.type === 'host:applySource')!
    await act(async () =>
      applyMountMessage('f1', {
        type: 'mount:sourceApplied',
        reqId: apply.reqId,
        filePath: 'DailyCheckinScreen.kt',
        sha256: 'sha-2',
      }),
    )
    expect(q<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!.value).toBe(edited)
    expect(band()).toBeNull()
  })

  it('rejects a backwards one-line range, and a late lookup error never marks the current answer failed', async () => {
    expect(
      reply({ highlightRange: { startLine: 9, startColumn: 8, endLine: 9, endColumn: 3 } }).highlightRange,
    ).toBeNull()
    await render()
    await act(async () => select('DailyCheckin.D3'))
    const d3 = asked().at(-1)!
    await act(async () => select('DailyCheckin.D7'))
    await act(async () => applyMountMessage('f1', reply({ nodeId: 'DailyCheckin.D7', reqId: asked().at(-1)!.reqId })))
    await act(async () =>
      applyMountMessage('f1', {
        type: 'mount:sourceError',
        reqId: d3.reqId!,
        filePath: 'DailyCheckinScreen.kt',
        message: 'late',
      }),
    )
    expect(useStore.getState().mountFrames.f1).toMatchObject({ sourceStatus: 'idle', sourceMessage: null })
    expect(band()).not.toBeNull()
  })
})
