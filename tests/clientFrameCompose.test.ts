// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { ClientCanvas } from '../shared/types'

const { useComposedFrame } = await import('../src/lib/frameCompose')
const { useStore } = await import('../src/lib/store')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let container: HTMLDivElement
let composed = ''

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  useStore.setState({ canvas: null })
})

describe('client frame composition', () => {
  it('keeps Finished frame composition frozen through token edits and follows tokens after Restore', async () => {
    useStore.setState({
      canvas: {
        id: 'c1',
        name: 'Canvas',
        createdAt: 0,
        updatedAt: 0,
        frames: [],
        pages: [
          {
            id: 'finished',
            name: 'Finished',
            finished: {
              at: 1,
              by: 'test',
              tokens: [{ name: '--ink', type: 'color', value: '#111', order: 0, updatedAt: 0, updatedBy: 'test' }],
              tokenThemes: [],
            },
          },
        ],
        tokens: [{ name: '--ink', type: 'color', value: '#222', order: 0, updatedAt: 1, updatedBy: 'test' }],
      } as ClientCanvas,
    })

    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    function Probe({ pageId }: { pageId: string }) {
      composed = useComposedFrame('<p style="color:var(--ink)">x</p>', { pageId }).html
      return null
    }
    await act(async () => root.render(createElement(Probe, { pageId: 'finished' })))
    expect(composed).toContain('--ink:#111')

    await act(async () =>
      useStore.setState((state) => ({
        canvas: {
          ...state.canvas!,
          tokens: [{ name: '--ink', type: 'color', value: '#333', order: 0, updatedAt: 2, updatedBy: 'test' }],
        },
      })),
    )
    expect(composed).toContain('--ink:#111')

    await act(async () =>
      useStore.setState((state) => ({
        canvas: {
          ...state.canvas!,
          pages: [{ id: 'finished', name: 'Finished' }],
        },
      })),
    )
    expect(composed).toContain('--ink:#333')
  })
})
