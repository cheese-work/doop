// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { CodeBlock } from '../src/components/ui/code-block'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLDivElement

beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root!.render(<CodeBlock text="npx doop" />))
})

afterEach(() => {
  if (root) act(() => root!.unmount())
  container.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const button = () => container.querySelector('button')!
const unmount = () => {
  act(() => root!.unmount())
  root = undefined
}

it('shows the check after a copy and goes back 1.5 s later', async () => {
  const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  await act(async () => button().click())
  expect(writeText).toHaveBeenCalledWith('npx doop')
  expect(button().getAttribute('aria-label')).toBe('Copied')
  act(() => {
    vi.advanceTimersByTime(1500)
  })
  expect(button().getAttribute('aria-label')).toBe('Copy')
})

it('restarts the 1.5 s when a new copy starts', async () => {
  vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  await act(async () => button().click())
  act(() => {
    vi.advanceTimersByTime(1000)
  })
  await act(async () => button().click())
  act(() => {
    vi.advanceTimersByTime(1000)
  })
  expect(button().getAttribute('aria-label')).toBe('Copied')
  expect(vi.getTimerCount()).toBe(1)
  act(() => {
    vi.advanceTimersByTime(500)
  })
  expect(button().getAttribute('aria-label')).toBe('Copy')
})

it('leaves no timer behind when it unmounts right after a copy', async () => {
  vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  await act(async () => button().click())
  expect(vi.getTimerCount()).toBe(1)
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('starts no timer when the clipboard write finishes after the unmount', async () => {
  let finish!: () => void
  vi.spyOn(navigator.clipboard, 'writeText').mockReturnValue(new Promise<void>((resolve) => (finish = resolve)))
  act(() => button().click())
  unmount()
  await act(async () => finish())
  expect(vi.getTimerCount()).toBe(0)
})
