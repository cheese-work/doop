// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PixelGrid } from '../src/components/PixelGrid'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (layoutZoom: number) => act(() => root.render(<PixelGrid layoutZoom={layoutZoom} />))
const grid = () => container.querySelector<HTMLElement>('[data-pixel-grid="frame"]')

describe('PixelGrid', () => {
  it.each([1, 1.01, 0.5])('renders nothing at layoutZoom %s (Stage owns the grid)', (zoom) => {
    render(zoom)
    expect(grid()).toBeNull()
    expect(container.innerHTML).toBe('')
  })

  it('renders above a mounted frame with a 1 / layoutZoom line at layoutZoom > 1.01', () => {
    render(4)
    const el = grid()
    expect(el).not.toBeNull()
    expect(el!.classList.contains('z-[3]')).toBe(true)
    expect(el!.classList.contains('pointer-events-none')).toBe(true)
    expect(el!.style.backgroundImage).toContain('0.25px')
    expect(el!.style.backgroundSize).toBe('1px 1px')
  })

  it('uses the line width 1 / layoutZoom for a non-integer zoom', () => {
    render(2.5)
    expect(grid()!.style.backgroundImage).toContain('0.4px')
  })
})
