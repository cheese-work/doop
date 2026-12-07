import { useMemo } from 'react'
import {
  composeFrame as compose,
  composeFrameHtml,
  sourceOf,
  type ComposedFrame,
  type ComposeOptions,
  type FrameResources,
} from '../../shared/frameCompose'
import type { ClientCanvas, Frame } from '../../shared/types'
import { framePageId } from '../../shared/pages'
import { requestFrame } from './frameBridge'
import { useStore } from './store'

/**
 * The browser's side of shared/frameCompose.ts. The store holds each frame's
 * source; the document a frame's iframe shows (or a standalone copy of it) is
 * that source with the canvas's component stylesheets and token values
 * composed in from the store, so a `tokens` or `component` room message
 * restyles every mounted frame without any frame being sent. What comes back
 * from a frame's runtime carries those blocks and is stripped (`frameSource`)
 * before it reaches the store, the undo history or the server.
 */

type Shared = Pick<ClientCanvas, 'tokens' | 'tokenThemes' | 'components' | 'pages'>

const NO_TOKENS: NonNullable<ClientCanvas['tokens']> = []
const NO_THEMES: string[] = []
const NO_COMPONENTS: NonNullable<ClientCanvas['components']> = []

function resourcesOf(canvas: Shared | null | undefined, pageId?: string): FrameResources {
  const finished = pageId ? canvas?.pages?.find((page) => page.id === pageId)?.finished : undefined
  return {
    tokens: finished?.tokens ?? canvas?.tokens ?? NO_TOKENS,
    themes: finished?.tokenThemes ?? canvas?.tokenThemes ?? NO_THEMES,
    components: canvas?.components ?? NO_COMPONENTS,
  }
}

/** The self-contained document for HTML of the open canvas. */
export function composeFrame(html: string, options?: ComposeOptions): string {
  return html ? composeFrameHtml(html, resourcesOf(useStore.getState().canvas, options?.pageId), options) : html
}

/** Compose a frame with the shared resources of its page. */
export function composeFrameFor(frame: Frame, html = frame.html): string {
  const canvas = useStore.getState().canvas
  const liveFrame = canvas?.frames.find((candidate) => candidate.id === frame.id) ?? frame
  const pageId = canvas?.id === liveFrame.canvasId ? framePageId(canvas, liveFrame) : liveFrame.pageId
  return composeFrame(html, { pageId })
}

/** The source of a document of the open canvas: what the store and the server keep. */
export function frameSource(html: string): string {
  return sourceOf(html, useStore.getState().canvas?.components ?? NO_COMPONENTS)
}

/** The composed document for a frame's HTML and what the canvas supplied to it,
 *  recomputed when the HTML or the canvas's tokens, themes or components change. Both
 *  strings stay equal while nothing the frame uses changed, so an effect keyed on them
 *  does not run for an unrelated token edit. */
export function useComposedFrame(html: string, options?: ComposeOptions): ComposedFrame {
  const tokens = useStore((s) => s.canvas?.tokens ?? NO_TOKENS)
  const themes = useStore((s) => s.canvas?.tokenThemes ?? NO_THEMES)
  const components = useStore((s) => s.canvas?.components ?? NO_COMPONENTS)
  const pages = useStore((s) => s.canvas?.pages)
  const partial = options?.partial === true
  const pageId = options?.pageId
  const finished = pageId ? pages?.find((page) => page.id === pageId)?.finished : undefined
  const frameTokens = finished?.tokens ?? tokens
  const frameThemes = finished?.tokenThemes ?? themes
  return useMemo(
    () =>
      html
        ? compose(html, { tokens: frameTokens, themes: frameThemes, components }, { partial, pageId })
        : { html, shared: '' },
    [html, frameTokens, frameThemes, components, partial, pageId],
  )
}

/** Show `html` (a frame's source) in the frame's runtime, composed. */
export function showFrameHtml(frameId: string, html: string) {
  const canvas = useStore.getState().canvas
  const frame = canvas?.frames.find((candidate) => candidate.id === frameId)
  return requestFrame(frameId, 'doop:html', { html: frame ? composeFrameFor(frame, html) : composeFrame(html) })
}
