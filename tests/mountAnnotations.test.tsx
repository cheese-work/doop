// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ElementComment, Frame } from '../shared/types'
import { CommentAnnotationSchema, parseOptionalAnnotation } from '../shared/comments'
import { emptyMountState, type MountNode } from '../src/lib/neutralMountBridge'
import {
  arrowHead,
  deepestMountNodeAt,
  mountNodeSourceRef,
  overlappingMountNodes,
  parseMountSourceRef,
  resolveAnnotation,
} from '../src/lib/mountAnnotations'
import { resolvePointerAction, toolForKey } from '../src/lib/tools'

const addComment = vi.fn((_frameId: string, _input: Record<string, unknown>) => Promise.resolve({}))
const updateFrame = vi.fn(() => Promise.resolve({}))
vi.mock('../src/lib/api', () => ({
  api: {
    addComment: (frameId: string, input: Record<string, unknown>) => addComment(frameId, input),
    addCanvasComment: vi.fn(() => Promise.resolve({})),
    replyComment: vi.fn(() => Promise.resolve({})),
    resolveComment: vi.fn(() => Promise.resolve({})),
    retryComment: vi.fn(() => Promise.resolve({})),
    updateFrame: (...args: unknown[]) => (updateFrame as (...a: unknown[]) => unknown)(...args),
    getCanvas: vi.fn(),
  },
  ApiError: class extends Error {},
  errorMessage: (_err: unknown, fallback: string) => fallback,
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
/* the live mount is a network iframe; the annotation layer over it is what is under test */
vi.mock('../src/components/NeutralMountFrame', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/components/NeutralMountFrame')>()),
  NeutralMountFrame: () => null,
}))

const { useStore } = await import('../src/lib/store')
const { FrameView } = await import('../src/components/FrameView')
const { TooltipProvider } = await import('../src/components/ui/tooltip')
const { drawingTarget, saveDrawing } = await import('../src/lib/drawing')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const URL_ = 'https://cooper.test/m'
const MOUNT_HTML = `<!doctype html><html><head><meta name="doop-extension-mount" content="${URL_}"></head><body></body></html>`
const FRAME: Frame = {
  id: 'mf',
  canvasId: 'c',
  name: 'Cooper home',
  x: 100,
  y: 50,
  width: 400,
  height: 800,
  html: MOUNT_HTML,
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Designer',
}

const node = (
  id: string,
  name: string,
  b: [number, number, number, number],
  extra: Partial<MountNode> = {},
): MountNode => ({
  id,
  name,
  kind: 'Composable',
  bounds: { x: b[0], y: b[1], width: b[2], height: b[3] },
  ownership: 'LOCAL',
  usedInCount: 1,
  props: {},
  children: [],
  ...extra,
})
const BUTTON = node('n-button', 'PrimaryButton', [20, 100, 200, 48], { sourceRef: 'ui/Buttons.kt:42' })
const TITLE = node('n-title', 'Title', [20, 20, 300, 40], { sourceRef: 'ui/Home.kt:17' })
const CARD = node('n-card', 'Card', [10, 80, 380, 200], { sourceRef: 'ui/Card.kt:9', children: [BUTTON] })
const ROOT = node('n-root', 'HomeScreen', [0, 0, 400, 800], { sourceRef: 'ui/Home.kt:5', children: [TITLE, CARD] })

describe('mount annotation geometry', () => {
  it('parses File.kt:line into a structured sourceRef with pixel bounds inside the frame', () => {
    expect(parseMountSourceRef('ui/Buttons.kt:42')).toEqual({ file: 'ui/Buttons.kt', line: 42 })
    expect(parseMountSourceRef('ui/Buttons.kt:42:7')).toEqual({ file: 'ui/Buttons.kt', line: 42 })
    expect(parseMountSourceRef('PrimaryButton')).toBeNull()
    expect(parseMountSourceRef('F.kt:0')).toBeNull()
    expect(mountNodeSourceRef(BUTTON, FRAME)).toEqual({
      file: 'ui/Buttons.kt',
      line: 42,
      composable: 'PrimaryButton',
      nodeId: 'n-button',
      boundsPx: { left: 20, top: 100, right: 220, bottom: 148 },
      imageWidthPx: 400,
      imageHeightPx: 800,
    })
    expect(mountNodeSourceRef(node('x', 'X', [0, 0, 1, 1]), FRAME)).toBeUndefined()
  })

  it('finds the deepest topmost layer at a point', () => {
    expect(deepestMountNodeAt([ROOT], { x: 30, y: 110 })?.id).toBe('n-button')
    expect(deepestMountNodeAt([ROOT], { x: 15, y: 90 })?.id).toBe('n-card')
    expect(deepestMountNodeAt([ROOT], { x: 399, y: 799 })?.id).toBe('n-root')
    expect(deepestMountNodeAt([ROOT], { x: 500, y: 10 })).toBeNull()
  })

  it('lists every layer a box touches, with sourceRef, outermost first', () => {
    const names = overlappingMountNodes([ROOT], { x: 0, y: 90, width: 60, height: 30 }, FRAME).map((n) => n.name)
    expect(names).toEqual(['HomeScreen', 'Card', 'PrimaryButton'])
    expect(overlappingMountNodes([ROOT], { x: 0, y: 700, width: 20, height: 20 }, FRAME).map((n) => n.name)).toEqual([
      'HomeScreen',
    ])
  })

  it('resolves each gesture to its annotation kind and pin point', () => {
    const layer = resolveAnnotation({ kind: 'layer', at: { x: 30, y: 110 } }, [ROOT], FRAME)
    expect(layer.annotation).toMatchObject({ kind: 'layer', nodeId: 'n-button', label: 'PrimaryButton' })
    expect(layer.annotation).toMatchObject({ sourceRef: { file: 'ui/Buttons.kt', line: 42 } })
    const rect = resolveAnnotation({ kind: 'rect', rect: { x: 0, y: 10, width: 100, height: 30 } }, [ROOT], FRAME)
    expect(rect.annotation).toMatchObject({
      kind: 'rect',
      rect: { x: 0, y: 10, width: 100, height: 30 },
      overlappingNodes: [{ name: 'HomeScreen' }, { name: 'Title', sourceRef: { line: 17 } }],
    })
    expect(rect.point).toEqual({ x: 0, y: 10 })
    const arrow = resolveAnnotation({ kind: 'arrow', from: { x: 300, y: 400 }, to: { x: 30, y: 110 } }, [ROOT], FRAME)
    expect(arrow.annotation).toMatchObject({
      kind: 'arrow',
      from: { x: 300, y: 400 },
      to: { x: 30, y: 110 },
      targetNode: { nodeId: 'n-button', sourceRef: { file: 'ui/Buttons.kt' } },
    })
    expect(arrow.point).toEqual({ x: 300, y: 400 })
    /* a click on no layer is a plain frame pin */
    expect(resolveAnnotation({ kind: 'layer', at: { x: 5, y: 5 } }, [], FRAME).annotation).toBeUndefined()
  })

  it('puts the arrowhead tip on the target', () => {
    const [tip, a, b] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 10)
    expect(tip).toEqual({ x: 100, y: 0 })
    expect(a.x).toBeLessThan(100)
    expect(a.y).toBeCloseTo(-b.y)
  })
})

describe('annotation payload validation', () => {
  it('accepts the three kinds and rejects malformed ones', () => {
    expect(CommentAnnotationSchema.safeParse({ kind: 'layer', nodeId: 'n', label: 'L' }).success).toBe(true)
    expect(
      CommentAnnotationSchema.safeParse({
        kind: 'rect',
        rect: { x: 0, y: 0, width: 5, height: 5 },
        overlappingNodes: [],
      }).success,
    ).toBe(true)
    expect(CommentAnnotationSchema.safeParse({ kind: 'arrow', from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }).success).toBe(
      true,
    )
    expect(CommentAnnotationSchema.safeParse({ kind: 'arrow', from: { x: 0, y: 0 } }).success).toBe(false)
    expect(CommentAnnotationSchema.safeParse({ kind: 'blob' }).success).toBe(false)
    expect(
      CommentAnnotationSchema.safeParse({
        kind: 'rect',
        rect: { x: 0, y: 0, width: -1, height: 5 },
        overlappingNodes: [],
      }).success,
    ).toBe(false)
    expect(parseOptionalAnnotation(undefined)).toEqual({ ok: true, value: undefined })
    expect(parseOptionalAnnotation({ kind: 'nope' }).ok).toBe(false)
  })
})

describe('the arrow tool', () => {
  it('is on A, annotates on frames and does nothing on the bare canvas', () => {
    expect(toolForKey('a')).toBe('arrow')
    const press = { tool: 'arrow' as const, button: 0, pointerType: 'mouse', spaceHeld: false }
    expect(resolvePointerAction({ ...press, target: 'frame' })).toBe('annotate')
    expect(resolvePointerAction({ ...press, target: 'background' })).toBe('none')
    expect(resolvePointerAction({ ...press, target: 'frame', spaceHeld: true })).toBe('pan')
  })
})

describe('mount frames are never drawn into', () => {
  beforeEach(() => {
    updateFrame.mockClear()
    useStore.getState().setCanvas({ id: 'c', name: 'C', frames: [FRAME], createdAt: 1, updatedAt: 1 })
  })

  it('a shape pressed on a mount frame is a standalone element, a rectangle a callout on it', () => {
    const inside = { x: 200, y: 200 }
    for (const tool of ['circle', 'path', 'text'] as const) {
      const target = drawingTarget(inside, tool)
      expect(target?.frameId, tool).toBeUndefined()
      expect(target?.mountFrameId, tool).toBeUndefined()
    }
    const rect = drawingTarget(inside, 'rectangle')
    expect(rect?.frameId).toBeUndefined()
    expect(rect?.mountFrameId).toBe('mf')
  })

  it('saveDrawing refuses a mount frame even when handed its id, and leaves frame.html alone', async () => {
    const before = FRAME.html
    await saveDrawing(
      { tool: 'rectangle', x: 150, y: 100, width: 50, height: 50 },
      { canvasId: 'c', pageId: null, frameId: 'mf' },
    )
    expect(updateFrame).not.toHaveBeenCalled()
    expect(useStore.getState().canvas?.frames[0]?.html).toBe(before)
    expect(useStore.getState().notice?.text).toMatch(/mount/i)
  })
})

describe('annotating a Cooper mount frame', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    addComment.mockClear()
    updateFrame.mockClear()
    useStore.getState().setCanvas({ id: 'c', name: 'C', frames: [FRAME], createdAt: 1, updatedAt: 1 })
    useStore.getState().setComments([])
    useStore.getState().setTool('select')
    useStore.getState().pickElement(null)
    useStore.getState().select('mf')
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() =>
      root.render(
        <TooltipProvider>
          <FrameView frame={FRAME} layoutZoom={1} />
        </TooltipProvider>,
      ),
    )
    act(() => useStore.getState().setMountFrame('mf', { ...emptyMountState(URL_), ready: true, nodes: [ROOT] }))
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const surface = () => container.querySelector<HTMLElement>('[data-testid="mount-annotation-surface"]')!
  function stubBox() {
    const box = { left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800, x: 0, y: 0, toJSON: () => ({}) }
    vi.spyOn(surface(), 'getBoundingClientRect').mockReturnValue(box)
  }
  const ptr = (type: string, x: number, y: number) =>
    new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y, pointerId: 1, isPrimary: true })
  function drag(from: [number, number], to: [number, number]) {
    stubBox()
    act(() => void surface().dispatchEvent(ptr('pointerdown', ...from)))
    act(() => void window.dispatchEvent(ptr('pointermove', ...to)))
    act(() => void window.dispatchEvent(ptr('pointerup', ...to)))
  }
  async function post(text: string) {
    const ta = container.querySelector<HTMLTextAreaElement>('textarea')!
    expect(ta).not.toBeNull()
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setter.call(ta, text)
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Post',
    )!
    await act(async () => {
      button.click()
      await Promise.resolve()
    })
  }

  it('Comment tool: a click on a layer comments on it with its Kotlin sourceRef', async () => {
    act(() => useStore.getState().setTool('comment'))
    drag([30, 110], [30, 110])
    await post('Make it taller')
    expect(addComment).toHaveBeenCalledTimes(1)
    const [frameId, input] = addComment.mock.calls[0]!
    expect(frameId).toBe('mf')
    expect(input).toMatchObject({
      text: 'Make it taller',
      x: 30,
      y: 110,
      sourceRef: { file: 'ui/Buttons.kt', line: 42 },
      annotation: {
        kind: 'layer',
        nodeId: 'n-button',
        label: 'PrimaryButton',
        sourceRef: { file: 'ui/Buttons.kt', line: 42 },
      },
    })
    expect(updateFrame).not.toHaveBeenCalled()
  })

  it('Comment tool: a drag of 8px or more boxes a region with its overlapping layers', async () => {
    act(() => useStore.getState().setTool('comment'))
    drag([0, 90], [60, 120])
    expect(container.querySelector('[data-testid="mount-annotation-draft-rect"]')).not.toBeNull()
    await post('Align these')
    const input = addComment.mock.calls[0]![1] as {
      annotation: { kind: string; rect: unknown; overlappingNodes: { name: string; sourceRef?: { line: number } }[] }
    }
    expect(input.annotation.kind).toBe('rect')
    expect(input.annotation.rect).toEqual({ x: 0, y: 90, width: 60, height: 30 })
    expect(input.annotation.overlappingNodes.map((n) => n.name)).toEqual(['HomeScreen', 'Card', 'PrimaryButton'])
    expect(input.annotation.overlappingNodes[2]!.sourceRef?.line).toBe(42)
    expect(updateFrame).not.toHaveBeenCalled()
  })

  it('a drag under 8 screen px is a click, not a box', async () => {
    act(() => useStore.getState().setTool('comment'))
    drag([30, 110], [34, 113])
    await post('Just the button')
    expect((addComment.mock.calls[0]![1] as { annotation: { kind: string } }).annotation.kind).toBe('layer')
  })

  it('Arrow tool: a drag points at the layer under its tip', async () => {
    act(() => useStore.getState().setTool('arrow'))
    drag([300, 400], [30, 110])
    await post('This one is off')
    const input = addComment.mock.calls[0]![1] as {
      x: number
      y: number
      annotation: {
        kind: string
        from: unknown
        to: unknown
        targetNode?: { nodeId: string; sourceRef?: { file: string } }
      }
    }
    expect(input.annotation.kind).toBe('arrow')
    expect(input.annotation.from).toEqual({ x: 300, y: 400 })
    expect(input.annotation.to).toEqual({ x: 30, y: 110 })
    expect(input.annotation.targetNode).toMatchObject({ nodeId: 'n-button', sourceRef: { file: 'ui/Buttons.kt' } })
    /* the composer is anchored at the arrow's tail */
    expect([input.x, input.y]).toEqual([300, 400])
    expect(updateFrame).not.toHaveBeenCalled()
  })

  it('Arrow tool: a click with no drag makes nothing', () => {
    act(() => useStore.getState().setTool('arrow'))
    drag([300, 400], [300, 400])
    expect(container.querySelector('textarea')).toBeNull()
  })

  it('Rectangle tool over a mount frame opens the same callout composer, without drawing into the page', async () => {
    act(() =>
      useStore.getState().requestMountAnnotation({
        frameId: 'mf',
        gesture: { kind: 'rect', rect: { x: 0, y: 10, width: 100, height: 30 } },
      }),
    )
    await post('Tighten this block')
    const input = addComment.mock.calls[0]![1] as { annotation: { kind: string; overlappingNodes: { name: string }[] } }
    expect(input.annotation.kind).toBe('rect')
    expect(input.annotation.overlappingNodes.map((n) => n.name)).toEqual(['HomeScreen', 'Title'])
    expect(updateFrame).not.toHaveBeenCalled()
    expect(useStore.getState().mountAnnotationRequest).toBeNull()
  })

  it('pressing C with a layer selected comments on that layer', async () => {
    act(() => useStore.getState().patchMountFrame('mf', { selectedId: 'n-card', selectedNode: CARD }))
    act(() => useStore.getState().setTool('comment'))
    await post('Round the corners')
    expect(addComment.mock.calls[0]![1]).toMatchObject({
      annotation: { kind: 'layer', nodeId: 'n-card', sourceRef: { file: 'ui/Card.kt', line: 9 } },
      sourceRef: { file: 'ui/Card.kt' },
    })
  })

  describe('callouts on the frame chrome', () => {
    const rectComment: ElementComment = {
      id: 'k-rect',
      canvasId: 'c',
      frameId: 'mf',
      snippet: '',
      from: 'Designer',
      text: 'box',
      at: 2,
      x: 0,
      y: 10,
      annotation: { kind: 'rect', rect: { x: 0, y: 10, width: 100, height: 30 }, overlappingNodes: [] },
    }
    const arrowComment: ElementComment = {
      ...rectComment,
      id: 'k-arrow',
      text: 'arrow',
      at: 3,
      annotation: { kind: 'arrow', from: { x: 300, y: 400 }, to: { x: 30, y: 110 } },
    }

    it('draws unresolved rect and arrow callouts, and drops them when resolved', () => {
      act(() => useStore.getState().setComments([arrowComment, rectComment]))
      act(() => useStore.getState().setTool('comment'))
      expect(container.querySelector('[data-testid="mount-annotation-rect"]')).not.toBeNull()
      expect(container.querySelector('[data-testid="mount-annotation-arrow"] polygon')).not.toBeNull()
      act(() => useStore.getState().setComments([arrowComment, { ...rectComment, resolvedAt: 9, resolvedBy: 'me' }]))
      expect(container.querySelector('[data-testid="mount-annotation-rect"]')).toBeNull()
      expect(container.querySelector('[data-testid="mount-annotation-arrow"]')).not.toBeNull()
    })

    it('hides callouts with the comments view option', () => {
      act(() => useStore.getState().setComments([rectComment]))
      act(() => useStore.getState().setTool('select'))
      expect(container.querySelector('[data-testid="mount-annotation-rect"]')).not.toBeNull()
      act(() => useStore.getState().toggleViewOption('comments'))
      expect(container.querySelector('[data-testid="mount-annotation-rect"]')).toBeNull()
      act(() => useStore.getState().toggleViewOption('comments'))
    })
  })
})
