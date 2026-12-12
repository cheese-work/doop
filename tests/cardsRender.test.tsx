// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CARD_CATALOG_DIGEST, CARD_VERSION, CardHost } from '../src/lib/cards'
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

const opts = { allowedActionHosts: ['promo.example.com'] }
const good = {
  version: CARD_VERSION,
  catalogDigest: CARD_CATALOG_DIGEST,
  root: {
    type: 'Column',
    children: [
      {
        type: 'PromoBanner',
        props: { title: '<b>Sale</b>', ctaLabel: 'Open', actionUri: 'https://promo.example.com/a' },
      },
    ],
  },
}

it('renders a valid Promo Banner as text, never as markup', () => {
  act(() => root.render(<CardHost payload={good} options={opts} />))
  expect(container.querySelector('[data-card="PromoBanner"]')).not.toBeNull()
  expect(container.textContent).toContain('<b>Sale</b>')
  expect(container.querySelector('b')).toBeNull()
  const a = container.querySelector('a')
  expect(a?.getAttribute('href')).toBe('https://promo.example.com/a')
  expect(a?.getAttribute('rel')).toBe('noopener noreferrer')
})

it('renders nothing and reports the reason when the payload is rejected', () => {
  const onReject = vi.fn()
  const bad = { ...good, catalogDigest: 'sha256:nope' }
  act(() => root.render(<CardHost payload={bad} options={opts} onReject={onReject} />))
  expect(container.innerHTML).toBe('')
  expect(onReject).toHaveBeenCalledWith(expect.objectContaining({ code: 'catalog_digest_mismatch' }))
})

it('routes a click through onAction with the validated URI only', () => {
  const onAction = vi.fn()
  act(() => root.render(<CardHost payload={good} options={opts} onAction={onAction} />))
  act(() => container.querySelector('a')?.click())
  expect(onAction).toHaveBeenCalledWith('https://promo.example.com/a')
})

it('renders Row and Text nodes: layout container plus escaped text', () => {
  const tree = {
    version: CARD_VERSION,
    catalogDigest: CARD_CATALOG_DIGEST,
    root: { type: 'Row', children: [{ type: 'Text', props: { text: '<i>hi</i> & bye' } }] },
  }
  act(() => root.render(<CardHost payload={tree} options={opts} />))
  const row = container.querySelector('[data-card="Row"]')
  expect(row).not.toBeNull()
  expect(row?.className).toContain('flex-row')
  const text = row?.querySelector('p[data-card="Text"]')
  expect(text?.textContent).toBe('<i>hi</i> & bye')
  expect(row?.querySelector('i')).toBeNull()
})
