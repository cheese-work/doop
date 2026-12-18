import { describe, expect, it } from 'vitest'
import type { ElementComment } from '../shared/types'
import {
  commentNodeId,
  formFactorSize,
  initialPreviewState,
  previewPins,
  previewReducer,
  previewStatus,
  sourceExcerpt,
  type PreviewEvent,
  type PreviewState,
} from '../src/lib/mountPreview'
import { parseMountMessage, type MountNode } from '../src/lib/neutralMountBridge'

const run = (events: PreviewEvent[], from: PreviewState = initialPreviewState) => events.reduce(previewReducer, from)

describe('preview builds', () => {
  it('loads the build meta.json names, and says Ready only on mount:ready', () => {
    const s = run([{ type: 'build', id: 'b1' }])
    expect(s.live).toEqual({ id: 'b1', key: 1 })
    expect(previewStatus(s).state).toBe('loading')
    expect(previewStatus(run([{ type: 'ready', key: 1 }], s)).state).toBe('ready')
  })

  it('loads a newer build out of sight and swaps it in only when it is ready', () => {
    const shown = run([
      { type: 'build', id: 'b1' },
      { type: 'ready', key: 1 },
      { type: 'build', id: 'b2' },
    ])
    expect(shown.live?.id).toBe('b1')
    expect(shown.staged).toEqual({ id: 'b2', key: 2 })
    expect(previewStatus(shown)).toEqual({ state: 'ready', updating: true, oldBuild: false })
    /* the same build reported again starts nothing */
    expect(run([{ type: 'build', id: 'b2' }], shown)).toBe(shown)
    const swapped = run([{ type: 'ready', key: 2 }], shown)
    expect(swapped.live).toEqual({ id: 'b2', key: 2 })
    expect(swapped.staged).toBeNull()
    expect(previewStatus(swapped)).toEqual({ state: 'ready', updating: false, oldBuild: false })
  })

  it('keeps the last good build on screen when a new one never starts, and Retry tries it again', () => {
    const failed = run([
      { type: 'build', id: 'b1' },
      { type: 'ready', key: 1 },
      { type: 'build', id: 'b2' },
      { type: 'timeout', key: 2, reason: 'did not start' },
    ])
    expect(failed.live?.id).toBe('b1')
    expect(failed.failed).toEqual({ id: 'b2', reason: 'did not start' })
    expect(previewStatus(failed)).toEqual({ state: 'ready', updating: false, oldBuild: true })
    /* polling the same failed build does not retry it on its own */
    expect(run([{ type: 'build', id: 'b2' }], failed)).toBe(failed)
    const retried = run([{ type: 'retry' }], failed)
    expect(retried.staged).toEqual({ id: 'b2', key: 3 })
    expect(retried.failed).toBeNull()
    /* Retry after a fixed build was published loads that one instead */
    expect(run([{ type: 'retry', id: 'b3' }], failed).staged?.id).toBe('b3')
  })

  it('treats a page that cannot draw as a failed build, live or staged', () => {
    const live = run([
      { type: 'build', id: 'b1' },
      { type: 'ready', key: 1, unavailable: 'no WebGL 2' },
    ])
    expect(previewStatus(live).state).toBe('error')
    expect(live.liveError).toBe('no WebGL 2')
    const staged = run([
      { type: 'build', id: 'b1' },
      { type: 'ready', key: 1 },
      { type: 'build', id: 'b2' },
      { type: 'ready', key: 2, unavailable: 'no WebGL 2' },
    ])
    expect(staged.live?.id).toBe('b1')
    expect(staged.failed?.reason).toBe('no WebGL 2')
  })

  it('with nothing good on screen, a new build or Retry reloads in place', () => {
    const down = run([
      { type: 'build', id: 'b1' },
      { type: 'timeout', key: 1, reason: 'did not start' },
    ])
    expect(previewStatus(down).state).toBe('error')
    const fixed = run([{ type: 'build', id: 'b2' }], down)
    expect(fixed.live).toEqual({ id: 'b2', key: 2 })
    expect(fixed.staged).toBeNull()
    expect(previewStatus(fixed).state).toBe('loading')
    const again = run([{ type: 'retry' }], down)
    expect(again.live).toEqual({ id: 'b1', key: 2 })
  })

  it('a late timeout or ready from an iframe that is gone changes nothing', () => {
    const s = run([
      { type: 'build', id: 'b1' },
      { type: 'ready', key: 1 },
    ])
    expect(run([{ type: 'timeout', key: 1, reason: 'x' }], s)).toBe(s)
    expect(run([{ type: 'ready', key: 9 }], s)).toBe(s)
  })

  it('an unreadable meta.json loads the screen without a build id, and never counts as a new build', () => {
    const s = run([{ type: 'build', id: null }])
    expect(s.live).toEqual({ id: null, key: 1 })
    expect(run([{ type: 'build', id: null }], s)).toBe(s)
  })
})

describe('mount:ready extras', () => {
  const ready = (extra: object) =>
    parseMountMessage({ protocol: 'doop-mount/v1', type: 'mount:ready', preview: 'S', viewport: {}, ...extra })

  it('reads sample states, dropping malformed ones', () => {
    const msg = ready({
      sessionPresets: [
        { label: ' Not claimed ', session: '{"claimed":false}' },
        { label: '', session: 'x' },
        { label: 'n', session: 3 },
        'junk',
        { label: 'Claimed', session: '{"claimed":true}' },
      ],
    })
    expect(msg?.type === 'mount:ready' && msg.sessionPresets).toEqual([
      { label: 'Not claimed', session: '{"claimed":false}' },
      { label: 'Claimed', session: '{"claimed":true}' },
    ])
    const none = ready({ sessionPresets: 'no' })
    expect(none?.type === 'mount:ready' && 'sessionPresets' in none).toBe(false)
  })

  it('reads why a page cannot draw', () => {
    const msg = ready({ unavailable: { code: 'WEBGL2_UNAVAILABLE', message: 'This browser has no WebGL 2.' } })
    expect(msg?.type === 'mount:ready' && msg.unavailable).toEqual({
      code: 'WEBGL2_UNAVAILABLE',
      message: 'This browser has no WebGL 2.',
    })
  })
})

describe('comment pins on the live screen', () => {
  const node = (id: string, x: number, y: number, w: number, h: number, children: MountNode[] = []): MountNode => ({
    id,
    name: id,
    kind: 'Box',
    bounds: { x, y, width: w, height: h },
    ownership: 'LOCAL',
    usedInCount: 1,
    props: {},
    children,
  })
  const nodes = [node('root', 0, 0, 375, 810, [node('cta', 40, 600, 295, 48)])]
  const comment = (over: Partial<ElementComment>): ElementComment => ({
    id: 'c1',
    canvasId: 'k',
    frameId: 'f',
    snippet: '',
    from: 'A',
    text: 'hi',
    at: 1,
    ...over,
  })

  it('finds the layer from the sourceRef, the annotation or the selector path', () => {
    const ref = { file: 'A.kt', line: 3, composable: 'X', boundsPx: { left: 0, top: 0, right: 1, bottom: 1 } }
    expect(commentNodeId(comment({ sourceRef: { ...ref, nodeId: 'cta', imageWidthPx: 1, imageHeightPx: 1 } }))).toBe(
      'cta',
    )
    expect(commentNodeId(comment({ annotation: { kind: 'layer', nodeId: 'cta', label: 'CTA' } as never }))).toBe('cta')
    expect(
      commentNodeId(
        comment({
          sourceRef: { ...ref, nodeId: '', imageWidthPx: 1, imageHeightPx: 1, selector: 'mount:root > cta' },
        }),
      ),
    ).toBe('cta')
  })

  it('puts a pin outside the top-right corner of its layer, never over it, and skips replies and resolved threads', () => {
    const scale = 2
    const box = { width: 750, height: 1620 }
    const comments = [
      comment({ id: 'c1', annotation: { kind: 'layer', nodeId: 'cta', label: 'CTA' } as never }),
      comment({ id: 'r1', parentId: 'c1' }),
      comment({ id: 'c2', resolvedAt: 5, x: 10, y: 10 }),
      comment({ id: 'c3', frameId: 'other', x: 10, y: 10 }),
    ]
    const pins = previewPins(comments, 'f', nodes, scale, box)
    expect(pins).toHaveLength(1)
    const pin = pins[0]!
    expect(pin).toMatchObject({ commentId: 'c1', nodeId: 'cta', replies: 1 })
    const cta = { left: 40 * scale, top: 600 * scale, right: 335 * scale, bottom: 648 * scale }
    /* the pin's box does not overlap the layer's */
    const overlaps = pin.left < cta.right && pin.left + 18 > cta.left && pin.top < cta.bottom && pin.top + 18 > cta.top
    expect(overlaps).toBe(false)
  })

  it('keeps a pin inside the screen, and falls back to the point for a layer the tree no longer has', () => {
    const edge = [node('root', 0, 0, 375, 810, [node('full', 0, 0, 375, 40)])]
    const [pin] = previewPins(
      [comment({ annotation: { kind: 'layer', nodeId: 'full', label: 'F' } as never })],
      'f',
      edge,
      1,
      { width: 375, height: 810 },
    )
    expect(pin!.left).toBeLessThanOrEqual(375 - 18)
    expect(pin!.top).toBeGreaterThanOrEqual(0)
    const [lost] = previewPins([comment({ x: 100, y: 200 })], 'f', nodes, 1, { width: 375, height: 810 })
    expect(lost).toMatchObject({ nodeId: null, left: 100, top: 182 })
    /* no tree yet: no pin at all, rather than one at a guessed point over a control */
    expect(previewPins([comment({ x: 100, y: 200 })], 'f', [], 1, { width: 375, height: 810 })).toEqual([])
  })
})

describe('form factors and source excerpts', () => {
  it('lays the screen out at the frame size unless another size is picked', () => {
    expect(formFactorSize({ width: 375, height: 810 }, null)).toEqual({ width: 375, height: 810 })
    expect(formFactorSize({ width: 375, height: 810 }, 'phone')).toEqual({ width: 412, height: 810 })
    expect(formFactorSize({ width: 375, height: 810 }, 'tablet')).toEqual({ width: 960, height: 810 })
    expect(formFactorSize({ width: 375, height: 810 }, 'nope')).toEqual({ width: 375, height: 810 })
  })

  it('shows the lines around the highlighted one', () => {
    const content = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n')
    const ex = sourceExcerpt(content, 20, 2)
    expect(ex.map((l) => l.number)).toEqual([18, 19, 20, 21, 22])
    expect(ex.filter((l) => l.hit).map((l) => l.text)).toEqual(['line 20'])
    expect(sourceExcerpt(content, null, 1).map((l) => l.number)).toEqual([1, 2])
  })
})

describe('sample states', () => {
  it('names the sample the screen shows, whatever the key order', async () => {
    const { sameSession } = await import('../src/lib/mountPreview')
    expect(sameSession('{"open":true,"claimed":false}', '{"claimed":false,"open":true}')).toBe(true)
    expect(sameSession('{"open":true,"claimed":false}', '{"open":true,"claimed":true}')).toBe(false)
    expect(sameSession('x', 'x')).toBe(true)
    expect(sameSession('x', 'y')).toBe(false)
    expect(sameSession(null, null)).toBe(true)
    expect(sameSession('{}', null)).toBe(false)
  })
})
