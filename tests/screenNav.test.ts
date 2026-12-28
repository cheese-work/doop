import { describe, expect, it } from 'vitest'
import { screenStacks } from '../shared/screenNav'
import type { Frame } from '../shared/types'

function screen(id: string, name: string, navigation?: object): Frame {
  return {
    id,
    name,
    x: 0,
    y: 0,
    width: 390,
    height: 844,
    canvasId: 'c',
    createdAt: 0,
    updatedAt: 0,
    updatedBy: 'tester',
    html: navigation ? `<script type="application/json" data-doop-nav>${JSON.stringify(navigation)}</script>` : '',
  }
}

describe('screen stacks', () => {
  it('uses explicit screen names and deduplicates links across their variants', () => {
    const stacks = screenStacks([
      screen('home', 'Home', {
        screen: 'Home',
        links: [{ to: 'submitting' }, { to: 'done' }, { to: 'home' }, { to: 'missing' }, { to: 'plain' }],
      }),
      screen('done', 'Complete', { screen: 'Generation', choices: [{ options: [{ to: 'home' }] }] }),
      screen('submitting', 'Submitting', { screen: 'Generation', links: [{ to: 'hidden' }] }),
      { ...screen('hidden', 'Hidden', {}), hidden: true },
      screen('plain', 'Plain'),
    ])
    expect(
      stacks.map(({ name, variants, destinations }) => [
        name,
        variants.map(({ frame }) => frame.id),
        [...destinations],
      ]),
    ).toEqual([
      ['Home', ['home'], ['Generation']],
      ['Generation', ['done', 'submitting'], ['Home']],
    ])
  })

  it('groups states on a legacy journey and leaves generic navigation labels intact', () => {
    const legacy = { group: 'Browse and create' }
    expect(
      screenStacks([
        screen('one', 'F02 · Select face, detecting', legacy),
        screen('two', 'F02 · Select face, detected', legacy),
        screen('other', 'F02 · Invoice editor', { group: 'Invoices' }),
      ]).map(({ name, variants }) => [name, variants.length]),
    ).toEqual([
      ['Select face', 2],
      ['Invoice editor', 1],
    ])
  })

  it('ignores malformed, non-JSON and absent navigation', () => {
    const frame = screen('bad', 'Bad')
    expect(
      screenStacks([
        frame,
        { ...frame, html: '<script data-doop-nav>{</script>' },
        { ...frame, html: '<script data-doop-nav>null</script>' },
      ]),
    ).toEqual([])
  })
})
