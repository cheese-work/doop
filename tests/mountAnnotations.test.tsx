// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, useRef } from 'react'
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
    /* the @-mention list each composer reads (upstream people mentions) */
    canvasPeople: vi.fn(() => Promise.resolve([])),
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
const { useCanvasDrawing } = await import('../src/components/CanvasDrawing')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const URL_ = 'https://mount.test/m'
const MOUNT_HTML = `<!doctype html><html><head><meta name="doop-extension-mount" content="${URL_}"></head><body></body></html>`
const FRAME: Frame = {
  id: 'mf',
  canvasId: 'c',
  name: 'Mounted home',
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
      selector: 'mount:n-button',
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
    expect(layer.annotation).toMatchObject({
      sourceRef: { file: 'ui/Buttons.kt', line: 42, selector: 'mount:n-button' },
    })
    /* stored the way a plain layer comment is: the `File.kt:line`, not the display name */
    expect(layer.snippet).toBe('ui/Buttons.kt:42')
    expect(layer.label).toBe('PrimaryButton')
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
    expect(arrow.snippet).toBe('ui/Buttons.kt:42')
    /* a click on no layer is a plain frame pin */
    expect(resolveAnnotation({ kind: 'layer', at: { x: 5, y: 5 } }, [], FRAME).annotation).toBeUndefined()
  })

  it('pins every gesture to its layer: the mount selector and the layer sourceRef (CHE-13187)', () => {
    const pin = (d: { selector: string; sourceRef?: { file: string; line: number } }) => [
      d.selector,
      d.sourceRef?.file,
      d.sourceRef?.line,
    ]
    const at = { x: 30, y: 110 }
    expect(pin(resolveAnnotation({ kind: 'layer', at }, [ROOT], FRAME))).toEqual([
      'mount:n-root > n-card > n-button',
      'ui/Buttons.kt',
      42,
    ])
    expect(pin(resolveAnnotation({ kind: 'arrow', from: { x: 300, y: 400 }, to: at }, [ROOT], FRAME))).toEqual([
      'mount:n-root > n-card > n-button',
      'ui/Buttons.kt',
      42,
    ])
    /* a box names the layer it covers best, not the screen behind it, nor a layer it merely grazes */
    const around = { x: 18, y: 98, width: 206, height: 52 }
    expect(pin(resolveAnnotation({ kind: 'rect', rect: around }, [ROOT], FRAME))).toEqual([
      'mount:n-root > n-card > n-button',
      'ui/Buttons.kt',
      42,
    ])
    /* a layer the mount gave no Kotlin line still pins by its selector; a click on no layer stays on the frame */
    const bare = node('n-bare', 'Bare', [0, 0, 50, 50])
    const unsourced = resolveAnnotation({ kind: 'layer', at: { x: 5, y: 5 } }, [bare], FRAME)
    expect(unsourced.selector).toBe('mount:n-bare')
    expect(unsourced.sourceRef).toBeUndefined()
    expect(resolveAnnotation({ kind: 'layer', at: { x: 5, y: 5 } }, [], FRAME).selector).toBe('body')
    expect(resolveAnnotation({ kind: 'rect', rect: { x: 0, y: 0, width: 5, height: 5 } }, [], FRAME).selector).toBe(
      'body',
    )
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

describe('annotating a mount frame', () => {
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
      /* the native anchor a plain layer comment sends: the source line as the snippet, the layer
         selector inside the sourceRef (top level and nested in the annotation), and as the comment's own
         selector (CHE-13187), never the frame-wide `body` */
      selector: 'mount:n-root > n-card > n-button',
      snippet: 'ui/Buttons.kt:42',
      sourceRef: { file: 'ui/Buttons.kt', line: 42, selector: 'mount:n-button' },
      annotation: {
        kind: 'layer',
        nodeId: 'n-button',
        label: 'PrimaryButton',
        sourceRef: { file: 'ui/Buttons.kt', line: 42, selector: 'mount:n-button' },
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
    /* the box is about the layer it covers best: its sourceRef and selector ride on the comment (CHE-13187) */
    expect(input).toMatchObject({
      selector: 'mount:n-root > n-card > n-button',
      snippet: 'ui/Buttons.kt:42',
      sourceRef: { file: 'ui/Buttons.kt', line: 42, nodeId: 'n-button', selector: 'mount:n-button' },
    })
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
    expect(input.annotation.targetNode).toMatchObject({
      nodeId: 'n-button',
      sourceRef: { file: 'ui/Buttons.kt', selector: 'mount:n-button' },
    })
    expect(input).toMatchObject({
      snippet: 'ui/Buttons.kt:42',
      selector: 'mount:n-root > n-card > n-button',
      sourceRef: { file: 'ui/Buttons.kt', line: 42, nodeId: 'n-button', selector: 'mount:n-button' },
    })
    /* the composer is anchored at the arrow's tail */
    expect([input.x, input.y]).toEqual([300, 400])
    expect(updateFrame).not.toHaveBeenCalled()
  })

  it('Arrow tool: a click with no drag makes nothing', () => {
    act(() => useStore.getState().setTool('arrow'))
    drag([300, 400], [300, 400])
    expect(container.querySelector('textarea')).toBeNull()
  })

  it('pressing C with a layer selected comments on that layer', async () => {
    act(() => useStore.getState().patchMountFrame('mf', { selectedId: 'n-card', selectedNode: CARD }))
    act(() => useStore.getState().setTool('comment'))
    await post('Round the corners')
    expect(addComment.mock.calls[0]![1]).toMatchObject({
      snippet: 'ui/Card.kt:9',
      annotation: {
        kind: 'layer',
        nodeId: 'n-card',
        sourceRef: { file: 'ui/Card.kt', line: 9, selector: 'mount:n-card' },
      },
      selector: 'mount:n-root > n-card',
      sourceRef: { file: 'ui/Card.kt', selector: 'mount:n-card' },
    })
  })

  describe('an unsent annotation draft', () => {
    const saved: ElementComment = {
      id: 'k-other',
      canvasId: 'c',
      frameId: 'mf',
      snippet: '',
      from: 'Designer',
      text: 'other thread',
      at: 2,
      x: 300,
      y: 600,
    }
    const typed = () => container.querySelector<HTMLTextAreaElement>('textarea')?.value
    function type(text: string) {
      const ta = container.querySelector<HTMLTextAreaElement>('textarea')!
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      act(() => {
        setter.call(ta, text)
        ta.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    const pin = () => container.querySelector<HTMLElement>('[title^="Designer: other thread"]')!
    const draftShape = () => container.querySelector('[data-testid="mount-annotation-draft-arrow"]')

    it('hides its shape while another thread is open and brings text and shape back when it closes', () => {
      act(() => useStore.getState().setComments([saved]))
      act(() => useStore.getState().setTool('arrow'))
      drag([300, 400], [30, 110])
      type('Half written')
      expect(draftShape()).not.toBeNull()
      act(() => void pin().click())
      /* only the open thread's reply field is left, empty */
      expect(typed()).toBe('')
      expect(draftShape()).toBeNull()
      act(() => void pin().click())
      expect(typed()).toBe('Half written')
      expect(draftShape()).not.toBeNull()
    })

    it('does not lend its shape to the next annotation after a thread switch', async () => {
      act(() => useStore.getState().setComments([saved]))
      act(() => useStore.getState().setTool('arrow'))
      drag([300, 400], [30, 110])
      act(() => void pin().click())
      act(() => useStore.getState().setTool('comment'))
      drag([5, 5], [5, 5])
      await post('Plain frame note')
      expect((addComment.mock.calls[0]![1] as { annotation: { kind: string } }).annotation.kind).toBe('layer')
    })

    it('keeps text typed, or a new annotation begun, while a post is still on its way', async () => {
      let land!: () => void
      addComment.mockImplementationOnce(() => new Promise((resolve) => (land = () => resolve({}))))
      act(() => useStore.getState().setTool('arrow'))
      drag([300, 400], [30, 110])
      type('First')
      const postButton = () =>
        [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Post')!
      await act(async () => {
        postButton().click()
        await Promise.resolve()
      })
      type('First, and more')
      await act(async () => {
        land()
        await Promise.resolve()
      })
      expect(typed()).toBe('First, and more')
      expect(draftShape()).not.toBeNull()

      /* a new annotation begun while that text is still on its way does not replace it either */
      addComment.mockImplementationOnce(() => new Promise((resolve) => (land = () => resolve({}))))
      await act(async () => {
        postButton().click()
        await Promise.resolve()
      })
      act(() => useStore.getState().setTool('comment'))
      drag([30, 110], [30, 110])
      expect(typed()).toBe('First, and more')
      await act(async () => {
        land()
        await Promise.resolve()
      })
      /* it landed and was all that was there: the composer is free for the next annotation */
      expect(container.querySelector('textarea')).toBeNull()
      drag([30, 110], [30, 110])
      expect(typed()).toBe('')
    })

    it('a new gesture does not clear or replace an unsent note, and the note posts on its own anchor', async () => {
      act(() => useStore.getState().setTool('comment'))
      drag([30, 110], [30, 110])
      type('Keep me')
      /* a second layer click, a box and an arrow while the note is unsent */
      drag([30, 110], [30, 110])
      expect(typed()).toBe('Keep me')
      drag([0, 90], [60, 120])
      expect(typed()).toBe('Keep me')
      expect(container.querySelector('[data-testid="mount-annotation-draft-rect"]')).toBeNull()
      act(() => useStore.getState().setTool('arrow'))
      drag([300, 400], [30, 110])
      expect(typed()).toBe('Keep me')
      expect(draftShape()).toBeNull()
      await post('Keep me')
      expect(addComment).toHaveBeenCalledTimes(1)
      expect(addComment.mock.calls[0]![1]).toMatchObject({
        text: 'Keep me',
        x: 30,
        y: 110,
        annotation: { kind: 'layer', nodeId: 'n-button' },
      })
      /* posted: the next gesture starts a fresh note */
      expect(container.querySelector('textarea')).toBeNull()
    })

    it('an empty composer is replaced by the next gesture', () => {
      act(() => useStore.getState().setTool('arrow'))
      drag([300, 400], [30, 110])
      expect(draftShape()).not.toBeNull()
      act(() => useStore.getState().setTool('comment'))
      drag([0, 90], [60, 120])
      expect(draftShape()).toBeNull()
      expect(container.querySelector('[data-testid="mount-annotation-draft-rect"]')).not.toBeNull()
    })

    it('a gesture while a thread is open over an unsent note leaves the note set aside, and it returns with the thread closed', () => {
      act(() => useStore.getState().setComments([saved]))
      act(() => useStore.getState().setTool('arrow'))
      drag([300, 400], [30, 110])
      type('Half written')
      act(() => void pin().click())
      expect(typed()).toBe('')
      act(() => useStore.getState().setTool('comment'))
      drag([30, 110], [30, 110])
      expect(typed()).toBe('')
      act(() => void pin().click())
      expect(typed()).toBe('Half written')
      expect(draftShape()).not.toBeNull()
    })

    it('a late response after a thread switch cannot clear text typed since', async () => {
      let land!: () => void
      addComment.mockImplementationOnce(() => new Promise((resolve) => (land = () => resolve({}))))
      act(() => useStore.getState().setComments([saved]))
      act(() => useStore.getState().setTool('arrow'))
      drag([300, 400], [30, 110])
      await post('Sent text')
      /* open another pin, come back, and edit the draft before the first post answers */
      act(() => void pin().click())
      act(() => void pin().click())
      expect(typed()).toBe('Sent text')
      type('Sent text, then more')
      await act(async () => {
        land()
        await Promise.resolve()
      })
      expect(typed()).toBe('Sent text, then more')
      expect(draftShape()).not.toBeNull()
    })

    it('a post that lands while its draft is set aside does not bring the sent text back', async () => {
      let land!: () => void
      addComment.mockImplementationOnce(() => new Promise((resolve) => (land = () => resolve({}))))
      act(() => useStore.getState().setComments([saved]))
      act(() => useStore.getState().setTool('arrow'))
      drag([300, 400], [30, 110])
      await post('Sent text')
      act(() => void pin().click())
      await act(async () => {
        land()
        await Promise.resolve()
      })
      act(() => void pin().click())
      expect(container.querySelector('[data-testid="mount-annotation-draft-arrow"]')).toBeNull()
      expect(typed() ?? '').not.toBe('Sent text')
    })

    it('brings the draft back when the other thread is dismissed with Escape', () => {
      act(() => useStore.getState().setComments([saved]))
      act(() => useStore.getState().setTool('arrow'))
      drag([300, 400], [30, 110])
      type('Half written')
      act(() => void pin().click())
      expect(draftShape()).toBeNull()
      act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      expect(typed()).toBe('Half written')
      expect(draftShape()).not.toBeNull()
      /* a second Escape discards it */
      act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      expect(container.querySelector('textarea')).toBeNull()
      expect(draftShape()).toBeNull()
    })

    it('brings the draft back when the other thread is resolved', () => {
      act(() => useStore.getState().setComments([saved]))
      act(() => useStore.getState().setTool('arrow'))
      drag([300, 400], [30, 110])
      type('Half written')
      act(() => void pin().click())
      const resolve = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Resolve',
      )!
      act(() => void resolve.click())
      expect(typed()).toBe('Half written')
      expect(draftShape()).not.toBeNull()
    })

    it('stays open with its text and shape when the post is rejected, and closes once a retry lands', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      act(() => useStore.getState().setTool('arrow'))
      drag([300, 400], [30, 110])
      addComment.mockRejectedValueOnce(new Error('offline'))
      await post('Do not lose me')
      expect(typed()).toBe('Do not lose me')
      expect(draftShape()).not.toBeNull()
      expect(container.textContent).toContain('did not go through')
      await post('Do not lose me')
      expect(addComment).toHaveBeenCalledTimes(2)
      expect(container.querySelector('textarea')).toBeNull()
      expect(draftShape()).toBeNull()
    })
  })

  describe('one unsent note across two mounted frames', () => {
    const OTHER: Frame = { ...FRAME, id: 'mg', name: 'Mounted settings', x: 700 }
    const saved: ElementComment = {
      id: 'k-a',
      canvasId: 'c',
      frameId: 'mf',
      snippet: '',
      from: 'Designer',
      text: 'thread on A',
      at: 2,
      x: 300,
      y: 600,
    }
    const typed = () => container.querySelector<HTMLTextAreaElement>('textarea')?.value
    function type(text: string) {
      const ta = container.querySelector<HTMLTextAreaElement>('textarea')!
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      act(() => {
        setter.call(ta, text)
        ta.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    /* a pointer gesture on the n-th frame's annotation surface (0 = A, 1 = B) */
    function dragOn(n: number, from: [number, number], to: [number, number]) {
      const el = container.querySelectorAll<HTMLElement>('[data-testid="mount-annotation-surface"]')[n]!
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: 400,
        bottom: 800,
        width: 400,
        height: 800,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      })
      act(() => void el.dispatchEvent(ptr('pointerdown', ...from)))
      act(() => void window.dispatchEvent(ptr('pointermove', ...to)))
      act(() => void window.dispatchEvent(ptr('pointerup', ...to)))
    }
    const draftArrow = () => container.querySelector('[data-testid="mount-annotation-draft-arrow"]')
    const draftRect = () => container.querySelector('[data-testid="mount-annotation-draft-rect"]')
    const select = (id: string) => act(() => useStore.getState().select(id))

    beforeEach(() => {
      act(() =>
        useStore.getState().setCanvas({ id: 'c', name: 'C', frames: [FRAME, OTHER], createdAt: 1, updatedAt: 1 }),
      )
      act(() =>
        root.render(
          <TooltipProvider>
            <FrameView frame={FRAME} layoutZoom={1} />
            <FrameView frame={OTHER} layoutZoom={1} />
          </TooltipProvider>,
        ),
      )
      act(() => useStore.getState().setMountFrame('mg', { ...emptyMountState(URL_), ready: true, nodes: [ROOT] }))
      act(() => useStore.getState().setMountFrame('mf', { ...emptyMountState(URL_), ready: true, nodes: [ROOT] }))
      select('mf')
      act(() => useStore.getState().setTool('arrow'))
      dragOn(0, [300, 400], [30, 110])
      type('Note on A')
    })

    it('a click or box on B while A has an unsent note leaves A selected with its note and anchor', async () => {
      act(() => useStore.getState().setTool('comment'))
      dragOn(1, [30, 110], [30, 110])
      expect(useStore.getState().selectedIds).toEqual(['mf'])
      expect(typed()).toBe('Note on A')
      expect(container.querySelectorAll('textarea')).toHaveLength(1)
      dragOn(1, [0, 90], [60, 120])
      expect(useStore.getState().selectedIds).toEqual(['mf'])
      expect(typed()).toBe('Note on A')
      expect(draftRect()).toBeNull()
      expect(draftArrow()).not.toBeNull()
      /* only A can post, at its own anchor */
      await post('Note on A')
      expect(addComment).toHaveBeenCalledTimes(1)
      expect(addComment.mock.calls[0]![0]).toBe('mf')
      expect(addComment.mock.calls[0]![1]).toMatchObject({
        x: 300,
        y: 400,
        annotation: { kind: 'arrow', from: { x: 300, y: 400 }, to: { x: 30, y: 110 } },
      })
      /* B works once A's note is posted */
      dragOn(1, [30, 110], [30, 110])
      expect(useStore.getState().selectedIds).toEqual(['mg'])
      expect(typed()).toBe('')
      await post('Note on B')
      expect(addComment.mock.calls[1]![0]).toBe('mg')
    })

    it('a rectangle request for B brings A and its note back', () => {
      act(() => {
        useStore.getState().select('mg')
        useStore.getState().requestMountAnnotation({
          frameId: 'mg',
          gesture: { kind: 'rect', rect: { x: 0, y: 90, width: 60, height: 30 } },
        })
      })
      expect(useStore.getState().selectedIds).toEqual(['mf'])
      expect(typed()).toBe('Note on A')
      expect(draftRect()).toBeNull()
      expect(draftArrow()).not.toBeNull()
    })

    it('picking B some other way sets the note aside and A selected again brings it back', () => {
      select('mg')
      expect(container.querySelector('textarea')).toBeNull()
      expect(draftArrow()).toBeNull()
      select('mf')
      expect(typed()).toBe('Note on A')
      expect(draftArrow()).not.toBeNull()
    })

    it('a note set aside behind a thread on A survives a gesture on B', () => {
      act(() => useStore.getState().setComments([saved]))
      act(() => void container.querySelector<HTMLElement>('[title^="Designer: thread on A"]')!.click())
      expect(draftArrow()).toBeNull()
      act(() => useStore.getState().setTool('comment'))
      dragOn(1, [30, 110], [30, 110])
      expect(useStore.getState().selectedIds).toEqual(['mf'])
      expect(container.querySelector('[data-testid="mount-annotation-draft-arrow"]')).toBeNull()
      act(() => void container.querySelector<HTMLElement>('[title^="Designer: thread on A"]')!.click())
      expect(typed()).toBe('Note on A')
      expect(draftArrow()).not.toBeNull()
    })

    const title = (n: number) => container.querySelectorAll<HTMLElement>('[data-frame-title]')[n]!
    const press = (el: HTMLElement) =>
      act(
        () =>
          void el.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              button: 0,
              pointerId: 1,
              isPrimary: true,
              pointerType: 'mouse',
            }),
          ),
      )

    it("a click on A's or B's title while A has an unsent note keeps A's text and shape", async () => {
      act(() => useStore.getState().setTool('comment'))
      press(title(0))
      expect(typed()).toBe('Note on A')
      expect(draftArrow()).not.toBeNull()
      press(title(1))
      expect(useStore.getState().selectedIds).toEqual(['mf'])
      expect(typed()).toBe('Note on A')
      expect(draftArrow()).not.toBeNull()
      expect(container.querySelectorAll('textarea')).toHaveLength(1)
      await post('Note on A')
      expect(addComment).toHaveBeenCalledTimes(1)
      expect(addComment.mock.calls[0]![0]).toBe('mf')
      expect(addComment.mock.calls[0]![1]).toMatchObject({ x: 300, y: 400, annotation: { kind: 'arrow' } })
      /* posted: the titles work again */
      press(title(1))
      expect(useStore.getState().selectedIds).toEqual(['mg'])
      expect(container.querySelectorAll('textarea')).toHaveLength(1)
      expect(typed()).toBe('')
    })

    it('titles leave a note set aside behind a thread alone, and work after it is discarded', () => {
      act(() => useStore.getState().setComments([saved]))
      act(() => void container.querySelector<HTMLElement>('[title^="Designer: thread on A"]')!.click())
      act(() => useStore.getState().setTool('comment'))
      press(title(0))
      press(title(1))
      expect(useStore.getState().selectedIds).toEqual(['mf'])
      act(() => void container.querySelector<HTMLElement>('[title^="Designer: thread on A"]')!.click())
      expect(typed()).toBe('Note on A')
      expect(draftArrow()).not.toBeNull()
      act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      expect(container.querySelector('textarea')).toBeNull()
      press(title(1))
      expect(useStore.getState().selectedIds).toEqual(['mg'])
      expect(container.querySelectorAll('textarea')).toHaveLength(1)
    })

    it('B works after A discards its note with Escape', () => {
      act(() => useStore.getState().setTool('comment'))
      act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      expect(container.querySelector('textarea')).toBeNull()
      dragOn(1, [30, 110], [30, 110])
      expect(useStore.getState().selectedIds).toEqual(['mg'])
      expect(typed()).toBe('')
      expect(container.querySelectorAll('textarea')).toHaveLength(1)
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

    const rect = () => container.querySelector('[data-testid="mount-annotation-rect"]')
    const hidden = () => (useStore.getState().viewOptions.comments ? 0 : 1)

    it('hides saved callouts with the comments view option, whatever the tool or thread', () => {
      act(() => useStore.getState().setComments([rectComment, arrowComment]))
      act(() => useStore.getState().setTool('select'))
      expect(rect()).not.toBeNull()
      act(() => useStore.getState().toggleViewOption('comments'))
      expect(hidden()).toBe(1)
      for (const tool of ['select', 'comment', 'arrow'] as const) {
        act(() => useStore.getState().setTool(tool))
        expect(rect(), `${tool} tool`).toBeNull()
        expect(container.querySelector('[data-testid="mount-annotation-arrow"]'), `${tool} tool`).toBeNull()
      }
      act(() => useStore.getState().requestOpenThread('k-rect'))
      expect(rect(), 'open thread').toBeNull()
      act(() => useStore.getState().toggleViewOption('comments'))
      expect(rect()).not.toBeNull()
    })

    it('lights a callout up while its pin is hovered or its thread is open', () => {
      act(() => useStore.getState().setComments([rectComment]))
      const pin = container.querySelector<HTMLElement>('[title^="Designer: box"]')!
      expect(rect()!.hasAttribute('data-highlighted')).toBe(false)
      act(() => void pin.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })))
      expect(rect()!.hasAttribute('data-highlighted')).toBe(true)
      act(() => void pin.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })))
      expect(rect()!.hasAttribute('data-highlighted')).toBe(false)
      act(() => void pin.click())
      expect(rect()!.hasAttribute('data-highlighted')).toBe(true)
    })
  })
})

describe('many layers and a turned frame', () => {
  it('lists every layer a box touches, past a hundred, up to the bridge limit', () => {
    const many = Array.from({ length: 150 }, (_, i) =>
      node(`n-${i}`, `Item${i}`, [0, i, 50, 1], { sourceRef: `ui/List.kt:${i + 1}` }),
    )
    const screen = node('screen', 'Screen', [0, 0, 400, 800], { children: many })
    const list = resolveAnnotation({ kind: 'rect', rect: { x: 0, y: 0, width: 60, height: 200 } }, [screen], FRAME)
    const nodes = (list.annotation as { overlappingNodes: { nodeId: string; sourceRef?: { line: number } }[] })
      .overlappingNodes
    expect(nodes).toHaveLength(151)
    expect(nodes.at(-1)).toMatchObject({ nodeId: 'n-149', sourceRef: { line: 150 } })
    expect(
      CommentAnnotationSchema.safeParse({
        kind: 'rect',
        rect: { x: 0, y: 0, width: 1, height: 1 },
        overlappingNodes: Array.from({ length: 5001 }, (_, i) => ({ nodeId: `n${i}`, name: 'N' })),
      }).success,
    ).toBe(false)
  })

  describe('a Rectangle drag across two mount frames', () => {
    const A: Frame = FRAME
    const B: Frame = { ...FRAME, id: 'mg', name: 'Mounted settings', x: 700 }
    let container: HTMLDivElement
    let root: Root
    function Stage() {
      const ref = useRef<HTMLDivElement>(null as unknown as HTMLDivElement)
      const drawing = useCanvasDrawing(ref)
      return (
        <div ref={ref} data-testid="stage" onPointerDown={drawing.onPointerDown}>
          {drawing.preview}
        </div>
      )
    }
    const typed = () => container.querySelector<HTMLTextAreaElement>('textarea')?.value
    const ptr = (type: string, x: number, y: number) =>
      new PointerEvent(type, {
        bubbles: true,
        button: 0,
        clientX: x,
        clientY: y,
        pointerId: 1,
        isPrimary: true,
        pointerType: 'mouse',
      })
    function rectangle(from: [number, number], to: [number, number]) {
      const stage = container.querySelector<HTMLElement>('[data-testid="stage"]')!
      vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: 2000,
        bottom: 1000,
        width: 2000,
        height: 1000,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      })
      act(() => useStore.getState().setTool('rectangle'))
      act(() => void stage.dispatchEvent(ptr('pointerdown', ...from)))
      act(() => void window.dispatchEvent(ptr('pointermove', ...to)))
      act(() => void window.dispatchEvent(ptr('pointerup', ...to)))
    }
    /* B's design (30,110)-(90,150) is world (730,160)-(790,200) */
    const ON_B: [[number, number], [number, number]] = [
      [730, 160],
      [790, 200],
    ]

    beforeEach(() => {
      addComment.mockClear()
      useStore.getState().setCanvas({ id: 'c', name: 'C', frames: [A, B], createdAt: 1, updatedAt: 1 })
      useStore.getState().setComments([])
      useStore.getState().setTool('select')
      useStore.getState().select('mf')
      container = document.createElement('div')
      document.body.appendChild(container)
      root = createRoot(container)
      act(() =>
        root.render(
          <TooltipProvider>
            <Stage />
            <FrameView frame={A} layoutZoom={1} />
            <FrameView frame={B} layoutZoom={1} />
          </TooltipProvider>,
        ),
      )
      for (const id of ['mf', 'mg'])
        act(() => useStore.getState().setMountFrame(id, { ...emptyMountState(URL_), ready: true, nodes: [ROOT] }))
    })
    afterEach(() => {
      act(() => root.unmount())
      container.remove()
    })

    it("never selects B or opens a box on it while A has an unsent note, and works once A's note is gone", () => {
      /* A's note: a box drawn over A */
      rectangle([130, 140], [190, 170])
      expect(useStore.getState().selectedIds).toEqual(['mf'])
      const ta = container.querySelector<HTMLTextAreaElement>('textarea')!
      expect(ta).not.toBeNull()
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      act(() => {
        setter.call(ta, 'Note on A')
        ta.dispatchEvent(new Event('input', { bubbles: true }))
      })
      const requests: unknown[] = []
      const unsubscribe = useStore.subscribe((s, prev) => {
        if (s.mountAnnotationRequest && s.mountAnnotationRequest !== prev.mountAnnotationRequest)
          requests.push(s.mountAnnotationRequest)
      })
      const selections: string[][] = []
      const unsubscribeSelect = useStore.subscribe((s, prev) => {
        if (s.selectedIds !== prev.selectedIds) selections.push(s.selectedIds)
      })
      rectangle(...ON_B)
      unsubscribe()
      unsubscribeSelect()
      /* B was never selected and never asked for a composer */
      expect(requests).toEqual([])
      expect(selections.flat()).not.toContain('mg')
      expect(useStore.getState().selectedIds).toEqual(['mf'])
      expect(typed()).toBe('Note on A')
      expect(container.querySelectorAll('textarea')).toHaveLength(1)
      /* A discards its note: B can start one */
      act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      expect(container.querySelector('textarea')).toBeNull()
      rectangle(...ON_B)
      expect(useStore.getState().selectedIds).toEqual(['mg'])
      expect(typed()).toBe('')
      expect(container.querySelectorAll('textarea')).toHaveLength(1)
    })
  })

  describe('a Rectangle drag over a turned mount frame', () => {
    const TURNED: Frame = { ...FRAME, rotation: 90 }
    let container: HTMLDivElement
    let root: Root

    function Stage() {
      const ref = useRef<HTMLDivElement>(null as unknown as HTMLDivElement)
      const drawing = useCanvasDrawing(ref)
      return (
        <div ref={ref} data-testid="stage" onPointerDown={drawing.onPointerDown}>
          {drawing.preview}
        </div>
      )
    }

    beforeEach(() => {
      addComment.mockClear()
      updateFrame.mockClear()
      useStore.getState().setCanvas({ id: 'c', name: 'C', frames: [TURNED], createdAt: 1, updatedAt: 1 })
      useStore.getState().setComments([])
      useStore.getState().setTool('rectangle')
      useStore.getState().select('mf')
      container = document.createElement('div')
      document.body.appendChild(container)
      root = createRoot(container)
      act(() =>
        root.render(
          <TooltipProvider>
            <Stage />
            <FrameView frame={TURNED} layoutZoom={1} />
          </TooltipProvider>,
        ),
      )
      act(() => useStore.getState().setMountFrame('mf', { ...emptyMountState(URL_), ready: true, nodes: [ROOT] }))
    })
    afterEach(() => {
      act(() => root.unmount())
      container.remove()
    })

    it('turns both corners back into the frame, so the callout lands on the layer under the drag', async () => {
      const stage = container.querySelector<HTMLElement>('[data-testid="stage"]')!
      vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: 1000,
        bottom: 1000,
        width: 1000,
        height: 1000,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      })
      /* the frame sits at (100,50) 400×800, turned 90° about (300,450): its button box
         (20,100)–(220,148) is on screen from world (600,270) to (552,470) */
      const ptr = (type: string, x: number, y: number) =>
        new PointerEvent(type, {
          bubbles: true,
          button: 0,
          clientX: x,
          clientY: y,
          pointerId: 1,
          isPrimary: true,
          pointerType: 'mouse',
        })
      act(() => void stage.dispatchEvent(ptr('pointerdown', 600, 270)))
      act(() => void window.dispatchEvent(ptr('pointermove', 552, 470)))
      act(() => void window.dispatchEvent(ptr('pointerup', 552, 470)))
      const ta = container.querySelector<HTMLTextAreaElement>('textarea')
      expect(ta, 'a callout composer opened').not.toBeNull()
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      act(() => {
        setter.call(ta!, 'On the button')
        ta!.dispatchEvent(new Event('input', { bubbles: true }))
      })
      const post = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Post',
      )!
      await act(async () => {
        post.click()
        await Promise.resolve()
      })
      const input = addComment.mock.calls[0]![1] as {
        annotation: {
          kind: string
          rect: { x: number; y: number; width: number; height: number }
          overlappingNodes: { name: string }[]
        }
      }
      expect(input.annotation.kind).toBe('rect')
      expect(input.annotation.rect.x).toBeCloseTo(20, 1)
      expect(input.annotation.rect.y).toBeCloseTo(100, 1)
      expect(input.annotation.rect.width).toBeCloseTo(200, 1)
      expect(input.annotation.rect.height).toBeCloseTo(48, 1)
      expect(input.annotation.overlappingNodes.map((n) => n.name)).toEqual(['HomeScreen', 'Card', 'PrimaryButton'])
      expect(updateFrame).not.toHaveBeenCalled()
    })

    /* a frame's design px for a world point, worked out here from first principles:
       turn the offset from the frame's centre back by `rotation` degrees */
    const local = (rotation: number, x: number, y: number) => {
      const r = (-rotation * Math.PI) / 180
      const dx = x - 300
      const dy = y - 450
      return { x: dx * Math.cos(r) - dy * Math.sin(r) + 200, y: dx * Math.sin(r) + dy * Math.cos(r) + 400 }
    }

    describe.each([30, 90, 200])('turned %i°', (rotation) => {
      const world = (lx: number, ly: number) => {
        const r = (rotation * Math.PI) / 180
        return {
          x: 300 + (lx - 200) * Math.cos(r) - (ly - 400) * Math.sin(r),
          y: 450 + (lx - 200) * Math.sin(r) + (ly - 400) * Math.cos(r),
        }
      }
      async function drawR(from: { x: number; y: number }, to: { x: number; y: number }) {
        const turned: Frame = { ...FRAME, rotation }
        act(() => useStore.getState().setCanvas({ id: 'c', name: 'C', frames: [turned], createdAt: 1, updatedAt: 1 }))
        act(() =>
          root.render(
            <TooltipProvider>
              <Stage />
              <FrameView frame={turned} layoutZoom={1} />
            </TooltipProvider>,
          ),
        )
        const stage = container.querySelector<HTMLElement>('[data-testid="stage"]')!
        vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
          left: 0,
          top: 0,
          right: 1000,
          bottom: 1000,
          width: 1000,
          height: 1000,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        })
        const ptr = (type: string, p: { x: number; y: number }) =>
          new PointerEvent(type, {
            bubbles: true,
            button: 0,
            clientX: p.x,
            clientY: p.y,
            pointerId: 1,
            isPrimary: true,
            pointerType: 'mouse',
          })
        act(() => void stage.dispatchEvent(ptr('pointerdown', from)))
        act(() => void window.dispatchEvent(ptr('pointermove', to)))
        /* mid-drag, the callout is drawn turned with the frame, as it will be saved */
        const preview = container.querySelector<HTMLElement>('[data-mount-callout-preview]')!
        const box = {
          left: parseFloat(preview.style.left),
          top: parseFloat(preview.style.top),
          w: parseFloat(preview.style.width),
          h: parseFloat(preview.style.height),
        }
        act(() => void window.dispatchEvent(ptr('pointerup', to)))
        const ta = container.querySelector<HTMLTextAreaElement>('textarea')!
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
        act(() => {
          setter.call(ta, 'Callout')
          ta.dispatchEvent(new Event('input', { bubbles: true }))
        })
        const post = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
          (b) => b.textContent?.trim() === 'Post',
        )!
        await act(async () => {
          post.click()
          await Promise.resolve()
        })
        const input = addComment.mock.calls.at(-1)![1] as {
          annotation: {
            rect: { x: number; y: number; width: number; height: number }
            overlappingNodes: { name: string }[]
          }
        }
        return { rect: input.annotation.rect, names: input.annotation.overlappingNodes.map((n) => n.name), box }
      }

      it('keeps the drag diagonal whichever way it is dragged', async () => {
        /* the button's box (20,100)–(220,148) in the frame, dragged corner to corner */
        const a = world(20, 100)
        const b = world(220, 148)
        const forward = await drawR(a, b)
        expect(forward.rect.x).toBeCloseTo(20, 1)
        expect(forward.rect.y).toBeCloseTo(100, 1)
        expect(forward.rect.width).toBeCloseTo(200, 1)
        expect(forward.rect.height).toBeCloseTo(48, 1)
        expect(forward.names).toEqual(['HomeScreen', 'Card', 'PrimaryButton'])
        expect(forward.box.w).toBeCloseTo(200, 1)
        expect(forward.box.h).toBeCloseTo(48, 1)
        addComment.mockClear()
        act(() => useStore.getState().setTool('rectangle'))
        const reverse = await drawR(b, a)
        expect(reverse.rect.x).toBeCloseTo(forward.rect.x, 1)
        expect(reverse.rect.y).toBeCloseTo(forward.rect.y, 1)
        expect(reverse.rect.width).toBeCloseTo(forward.rect.width, 1)
        expect(reverse.rect.height).toBeCloseTo(forward.rect.height, 1)
      })

      it('sizes a diagonal drag by its endpoints in the frame, not by the screen box', async () => {
        const from = { x: 350, y: 400 }
        const to = { x: 250, y: 500 }
        const p = local(rotation, from.x, from.y)
        const q = local(rotation, to.x, to.y)
        const got = await drawR(from, to)
        expect(got.rect.width).toBeCloseTo(Math.abs(q.x - p.x), 1)
        expect(got.rect.height).toBeCloseTo(Math.abs(q.y - p.y), 1)
      })
    })

    it('hit-tests the turned frame, not its axis-aligned box', () => {
      /* world (110, 60) is inside the unturned box's corner but outside the turned frame */
      expect(drawingTarget({ x: 110, y: 60 }, 'rectangle')?.mountFrameId).toBeUndefined()
      expect(drawingTarget({ x: 600, y: 270 }, 'rectangle')?.mountFrameId).toBe('mf')
    })
  })
})
