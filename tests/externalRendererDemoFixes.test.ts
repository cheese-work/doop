import { describe, expect, it } from 'vitest'
import { renderPreviewsSequentially } from '../src/lib/rendererSyncSequence'
import { isLayoutContainerComposable } from '../src/lib/inspectorControls'
import { rendererTimeoutMs, RENDERER_TIMEOUTS } from '../shared/rendererTimeouts'

describe('Sync All renders sequentially with progress', () => {
  it('never has more than one render in flight and reports 1/N..N/N', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const progress: Array<[number, number]> = []
    const previews = ['a', 'b', 'c'].map((previewId) => ({ previewId }))
    const out = await renderPreviewsSequentially(
      previews,
      async (p) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 5))
        inFlight -= 1
        return `render:${p.previewId}`
      },
      (done, total) => progress.push([done, total]),
    )
    expect(maxInFlight).toBe(1)
    expect(out).toEqual(['render:a', 'render:b', 'render:c'])
    expect(progress).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ])
  })
})

describe('render and override timeouts are 30s; health and previews stay at 10s', () => {
  it('uses 30s for /render and /override, 10s for the rest', () => {
    expect(RENDERER_TIMEOUTS.renderMs).toBe(30_000)
    expect(RENDERER_TIMEOUTS.defaultMs).toBe(10_000)
    expect(rendererTimeoutMs('/render')).toBe(30_000)
    expect(rendererTimeoutMs('/override')).toBe(30_000)
    expect(rendererTimeoutMs('/health')).toBe(10_000)
    expect(rendererTimeoutMs('/previews')).toBe(10_000)
    expect(rendererTimeoutMs('/tokens')).toBe(10_000)
  })
})

describe('inspector shows Spacing and Alignment only on layout containers', () => {
  it('hides them on leaf composables', () => {
    for (const leaf of ['Text', 'BasicText', 'Icon', 'Image', 'Spacer', 'Divider']) {
      expect(isLayoutContainerComposable(leaf)).toBe(false)
    }
  })
  it('shows them on containers, including qualified names', () => {
    for (const box of ['Column', 'Row', 'Box', 'LazyColumn', 'LazyRow', 'FlowRow', 'FlowColumn', 'Surface', 'Card']) {
      expect(isLayoutContainerComposable(box)).toBe(true)
    }
    expect(isLayoutContainerComposable('androidx.compose.foundation.layout.Column')).toBe(true)
  })
})
