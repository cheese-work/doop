// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Canvas, Frame } from '../shared/types'
import { mountMarkerHtml } from '../shared/mountApps'
import { MountPageViewContext } from '../src/lib/mountPageView'
import { SourceRefSchema } from '../shared/comments'
import { mountCommentHit, mountNodeSourceRef, parseMountSourceLocation, resolveMountHit } from '../src/lib/mountComment'
import { emptyMountState, type MountNode } from '../src/lib/neutralMountBridge'

const addComment = vi.fn(async (_frameId: string, _input: Record<string, unknown>) => ({}))
vi.mock('../src/lib/api', () => ({
  api: {
    addComment: (...args: Parameters<typeof addComment>) => addComment(...args),
    addCanvasComment: vi.fn(async () => ({})),
    /* the @-mention list each composer reads (upstream people mentions) */
    canvasPeople: vi.fn(() => Promise.resolve([])),
    replyComment: vi.fn(async () => ({})),
    resolveComment: vi.fn(async () => ({})),
    retryComment: vi.fn(async () => ({})),
    updateFrame: vi.fn(async () => ({})),
  },
  ApiError: class extends Error {},
  errorMessage: (_err: unknown, fallback: string) => fallback,
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { useStore } = await import('../src/lib/store')
const { FrameView } = await import('../src/components/FrameView')
const { TooltipProvider } = await import('../src/components/ui/tooltip')

const node = (
  id: string,
  name: string,
  bounds: [number, number, number, number],
  sourceRef: string | undefined,
  children: MountNode[] = [],
): MountNode => ({
  id,
  name,
  kind: 'composable',
  ...(sourceRef ? { sourceRef } : {}),
  bounds: { x: bounds[0], y: bounds[1], width: bounds[2], height: bounds[3] },
  ownership: 'LOCAL',
  usedInCount: 1,
  props: {},
  children,
})

const TITLE = node('Screen.kt:22:Text#0', 'Text', [24, 40, 200, 30], 'app/src/main/kotlin/Screen.kt:22')
const CARD = node('Screen.kt:18:BurstCard#0', 'BurstCard', [16, 24, 288, 120], 'Screen.kt:18', [TITLE])
const ROOT = node('Screen.kt:10:Column#0', 'Column', [0, 0, 320, 480], 'Screen.kt:10', [CARD])
const NO_SOURCE = node('anon#0', 'Spacer', [0, 400, 320, 40], undefined)

describe('CHE-12866 mount layer hit', () => {
  it('resolves the deepest layer under the point, the later sibling winning an overlap', () => {
    expect(resolveMountHit([ROOT], 30, 50)?.id).toBe(TITLE.id)
    expect(resolveMountHit([ROOT], 20, 130)?.id).toBe(CARD.id)
    expect(resolveMountHit([ROOT], 5, 5)?.id).toBe(ROOT.id)
    expect(resolveMountHit([ROOT], 400, 5)).toBeNull()
    const over = node('over#0', 'Over', [0, 0, 100, 100], 'A.kt:1')
    const under = node('under#0', 'Under', [0, 0, 100, 100], 'A.kt:2')
    expect(resolveMountHit([under, over], 10, 10)?.id).toBe('over#0')
  })

  it('parses file:line, ignoring a column and refusing what names no line', () => {
    expect(parseMountSourceLocation('Screen.kt:18')).toEqual({ file: 'Screen.kt', line: 18 })
    expect(parseMountSourceLocation('app/src/Screen.kt:22:4')).toEqual({ file: 'app/src/Screen.kt', line: 22 })
    expect(parseMountSourceLocation('Screen.kt')).toBeNull()
    expect(parseMountSourceLocation('Screen.kt:0')).toBeNull()
    expect(parseMountSourceLocation(undefined)).toBeNull()
  })

  it('builds a structured sourceRef the server schema accepts, clamped into the frame', () => {
    const ref = mountNodeSourceRef(TITLE, 320, 480)!
    expect(ref).toMatchObject({
      nodeId: 'Screen.kt:22:Text#0',
      composable: 'Text',
      file: 'app/src/main/kotlin/Screen.kt',
      line: 22,
      boundsPx: { left: 24, top: 40, right: 224, bottom: 70 },
    })
    expect(ref.selector).toBe('mount:Screen.kt:22:Text#0')
    expect(SourceRefSchema.safeParse(ref).success).toBe(true)
    const overflow = mountNodeSourceRef(node('o#0', 'O', [300, 470, 100, 100], 'O.kt:3'), 320, 480)!
    expect(overflow.boundsPx).toEqual({ left: 300, top: 470, right: 320, bottom: 480 })
    expect(SourceRefSchema.safeParse(overflow).success).toBe(true)
    expect(mountNodeSourceRef(NO_SOURCE, 320, 480)).toBeNull()
  })

  it('pins mount:<nodeId> with the source snippet; a layer without source carries none', () => {
    const hit = mountCommentHit([ROOT], { x: 30, y: 50 }, 320, 480)!
    expect(hit.selector).toBe('mount:Screen.kt:22:Text#0')
    expect(hit.snippet).toBe('app/src/main/kotlin/Screen.kt:22')
    expect(hit.sourceRef?.nodeId).toBe(TITLE.id)
    const bare = mountCommentHit([NO_SOURCE], { x: 10, y: 410 }, 320, 480)!
    expect(bare.selector).toBe('mount:anon#0')
    expect(bare.snippet).toBe('Spacer')
    expect(bare.sourceRef).toBeUndefined()
    expect(mountCommentHit([ROOT], { x: 999, y: 999 }, 320, 480)).toBeNull()
  })
})

describe('CHE-12866 Comment tool on a mount frame', () => {
  let root: Root
  let container: HTMLDivElement
  const frame: Frame = {
    id: 'mf',
    canvasId: 'c-mount',
    name: 'Compose screen',
    x: 0,
    y: 0,
    width: 320,
    height: 480,
    html: '<!doctype html><html><head><meta name="doop-extension-mount" content="https://x.test/m"></head><body></body></html>',
    createdAt: 1,
    updatedAt: 1,
    updatedBy: 'Designer',
  }

  beforeEach(async () => {
    addComment.mockClear()
    useStore.getState().setCanvas({ id: 'c-mount', name: 'c', frames: [frame], createdAt: 1, updatedAt: 1 } as Canvas)
    useStore.getState().pickElement(null)
    useStore.setState({
      mountFrames: { mf: { ...emptyMountState('https://x.test/m'), ready: true, nodes: [ROOT] } },
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('creates a comment carrying the layer nodeId and structured Kotlin sourceRef', async () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <FrameView frame={frame} layoutZoom={1} />
        </TooltipProvider>,
      ),
    )
    const surface = container.querySelector<HTMLElement>('[data-frame-surface]')!
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 320,
      bottom: 480,
      width: 320,
      height: 480,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    act(() => useStore.getState().setTool('comment'))
    act(() => {
      surface.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 30, clientY: 50 }))
    })
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!
    expect(textarea).not.toBeNull()
    expect(container.querySelector('[data-testid="comment-source-ref-badge"]')?.textContent).toContain('Screen.kt:22')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setter.call(textarea, 'Title is too small')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const post = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Post',
    )!
    await act(async () => {
      post.click()
      await Promise.resolve()
    })
    expect(addComment).toHaveBeenCalledTimes(1)
    const [frameId, input] = addComment.mock.calls[0]!
    expect(frameId).toBe('mf')
    expect(input).toMatchObject({
      text: 'Title is too small',
      snippet: 'app/src/main/kotlin/Screen.kt:22',
      sourceRef: expect.objectContaining({
        selector: 'mount:Screen.kt:22:Text#0',
        nodeId: 'Screen.kt:22:Text#0',
        composable: 'Text',
        file: 'app/src/main/kotlin/Screen.kt',
        line: 22,
      }),
    })
  })

  it('posts the node bounds in frame coordinates when a wider variant is fitted', async () => {
    const url = '/api/mounts/apps/sample/main/?screen=Home'
    const view = { id: '411.en', width: 411, locale: 'en', textSize: 100 }
    const cta = node('cta', 'Button', [311, 100, 35, 30], 'Home.kt:12')
    const fitted = { ...frame, width: 360, html: mountMarkerHtml(url) }
    act(() => {
      useStore.setState((s) => ({ canvas: { ...s.canvas!, frames: [fitted] } }))
      root.render(
        <TooltipProvider>
          <MountPageViewContext.Provider
            value={{
              source: '/api/mounts/apps/sample/main/meta.json',
              requested: view.id,
              selected: view,
              views: [view],
              loading: false,
              failed: false,
            }}
          >
            <FrameView frame={fitted} layoutZoom={1} mounted={false} />
          </MountPageViewContext.Provider>
        </TooltipProvider>,
      )
    })
    act(() => {
      useStore.getState().patchMountFrame(frame.id, { nodes: [cta] })
      useStore.getState().select(frame.id)
      useStore
        .getState()
        .requestMountAnnotation({ frameId: frame.id, gesture: { kind: 'layer', at: { x: 285, y: 96 } } })
    })
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!
    expect(textarea).not.toBeNull()
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setter.call(textarea, 'Button is too small')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const post = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.trim() === 'Post',
    )!
    await act(async () => post.click())
    expect(addComment.mock.calls[0]?.[1]).toMatchObject({
      sourceRef: { nodeId: 'cta', boundsPx: { left: 272, top: 87, right: 304, bottom: 114 } },
    })
  })
})
