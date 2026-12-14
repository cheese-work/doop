// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Canvas, Frame } from '../shared/types'

vi.mock('../src/lib/api', () => ({
  api: { canvasLibrary: () => new Promise(() => {}), updateFrame: () => Promise.resolve() },
  errorMessage: (_err: unknown, fallback: string) => fallback,
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
vi.mock('../src/lib/frameBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/frameBridge')>()),
  requestFrame: vi.fn(async () => null),
}))

const { useStore } = await import('../src/lib/store')
const { LayersPanel } = await import('../src/components/LayersPanel')
const { FrameView } = await import('../src/components/FrameView')
const { FrameKindIcon } = await import('../src/components/FrameKindIcon')
const { TooltipProvider } = await import('../src/components/ui/tooltip')

const frame: Frame = {
  id: 'f1',
  canvasId: 'c1',
  name: 'Home',
  x: 0,
  y: 0,
  width: 412,
  height: 800,
  html: '<!doctype html><html><head></head><body><p>A</p></body></html>',
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'me',
}
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  useStore.getState().setCanvas({ id: 'c1', name: 'Canvas', frames: [frame] } as Canvas)
  useStore.setState({ externalRendererFramesById: {} })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('CHE-12503 leading frame-kind icon', () => {
  it('draws the canonical Compose cube colours', () => {
    act(() => root.render(<FrameKindIcon kind="compose" />))
    const html = container.innerHTML.toLowerCase()
    for (const c of ['#3ddc84', '#4285f4', '#073042', '#ffffff']) expect(html).toContain(c)
  })

  it('draws the paired HTML and CSS badge colours', () => {
    act(() => root.render(<FrameKindIcon kind="html" />))
    const html = container.innerHTML.toLowerCase()
    for (const c of ['#e34f26', '#1572b6']) expect(html).toContain(c)
  })

  it('Layers row: the icon is the row icon, before the name, and no trailing kind badge remains', () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <LayersPanel onAddFrame={() => {}} />
        </TooltipProvider>,
      ),
    )
    const row = container.querySelector<HTMLElement>('[data-row-key="f1"]')!
    const icons = row.querySelectorAll('[data-testid="frame-kind-icon"]')
    expect(icons).toHaveLength(1)
    expect(icons[0]!.getAttribute('data-kind')).toBe('html')
    const icon = icons[0]!
    const name = [...row.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent === 'Home')!
    expect(icon.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(
      row.querySelector('[data-testid="mount-badge"], [data-testid="external-renderer-layers-frame-badge"]'),
    ).toBeNull()
  })

  it('Layers row of a Compose frame shows the cube', () => {
    useStore.setState({
      externalRendererFramesById: {
        f1: { sourceRefs: [], renderPngBase64: '', imageWidthPx: 412, imageHeightPx: 800 } as never,
      },
    })
    act(() =>
      root.render(
        <TooltipProvider>
          <LayersPanel onAddFrame={() => {}} />
        </TooltipProvider>,
      ),
    )
    expect(
      container.querySelector('[data-row-key="f1"] [data-testid="frame-kind-icon"]')?.getAttribute('data-kind'),
    ).toBe('compose')
  })

  it('Canvas header: the icon is the first header child, before the name, with a single icon', () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <FrameView frame={frame} layoutZoom={1} />
        </TooltipProvider>,
      ),
    )
    const header = container.querySelector<HTMLElement>('[data-frame-title]')!
    const icons = header.querySelectorAll('[data-testid="frame-kind-icon"]')
    expect(icons).toHaveLength(1)
    const first = header.firstElementChild!
    expect(first.getAttribute('data-testid')).toBe('frame-kind-icon')
    expect(header.textContent).toContain('Home')
    expect(
      header.querySelector('[data-testid="mount-badge"], [data-testid="external-renderer-frame-badge"]'),
    ).toBeNull()
  })
})
