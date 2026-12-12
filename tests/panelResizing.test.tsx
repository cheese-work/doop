// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Panel } from '../src/components/ui/panel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  document.documentElement.removeAttribute('data-panel-resizing')
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.documentElement.removeAttribute('data-panel-resizing')
})

function renderPanel() {
  act(() =>
    root.render(
      <Panel
        surface="floating"
        resize={{ label: 'Resize panel', edge: 'right', width: 264, min: 200, max: 400, onResize: () => {} }}
      >
        <div>body</div>
      </Panel>,
    ),
  )
}

it('toggles data-panel-resizing on :root during a panel resize drag and clears it on end or unmount', () => {
  renderPanel()
  const panel = container.querySelector('[data-slot="panel"]')!
  const handle = container.querySelector('[role="separator"]')!
  handle.setPointerCapture = () => {}
  handle.hasPointerCapture = () => false

  expect(document.documentElement.hasAttribute('data-panel-resizing')).toBe(false)
  expect(panel.hasAttribute('data-panel-resizing')).toBe(false)

  act(() => {
    handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 264 }))
  })
  expect(document.documentElement.hasAttribute('data-panel-resizing')).toBe(true)
  expect(panel.hasAttribute('data-panel-resizing')).toBe(true)

  act(() => {
    handle.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, clientX: 300 }))
  })
  expect(document.documentElement.hasAttribute('data-panel-resizing')).toBe(false)

  act(() => {
    handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 2, clientX: 264 }))
  })
  expect(document.documentElement.hasAttribute('data-panel-resizing')).toBe(true)

  act(() => root.unmount())
  expect(document.documentElement.hasAttribute('data-panel-resizing')).toBe(false)
})
