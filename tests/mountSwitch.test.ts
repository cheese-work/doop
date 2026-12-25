import { describe, expect, it } from 'vitest'
import { detectMountUrl, mountMarkerHtml, type MountedApp } from '../shared/mountApps.ts'
import { mountBranches, otherMountBranch, planMountSwitch } from '../shared/mountSwitch.ts'

const build = (branch: string, screens: string[] = [], app = 'sa004'): MountedApp => ({
  app,
  branch,
  mountUrl: `/api/mounts/apps/${app}/${branch}/`,
  updatedAt: null,
  screens,
})

const frame = (id: string, name: string, query = '', branch = 'old', app = 'sa004') => ({
  id,
  name,
  html: mountMarkerHtml(`/api/mounts/apps/${app}/${branch}/${query}`),
})

const apply = <F extends { id: string }>(frames: F[], plan: ReturnType<typeof planMountSwitch>): F[] =>
  frames.map((f) => ({ ...f, ...plan.changes.find((c) => c.frameId === f.id)?.patch }))

describe('planMountSwitch', () => {
  it('repoints this app’s frames and leaves other apps and plain designs alone', () => {
    const frames = [
      frame('a', 'sa004 / old · Home', '?screen=Home'),
      frame('b', 'Splash', '?theme=dark'),
      frame('c', 'Cart', '?screen=Cart', 'old', 'shop'),
      { id: 'd', name: 'Note', html: '<p>hi</p>' },
    ]
    const plan = planMountSwitch(frames, build('new'))
    expect(plan.changes.map((c) => c.frameId)).toEqual(['a', 'b'])
    expect(detectMountUrl(plan.changes[0]!.patch.html)).toBe('/api/mounts/apps/sa004/new/?screen=Home')
    expect(detectMountUrl(plan.changes[1]!.patch.html)).toBe('/api/mounts/apps/sa004/new/?theme=dark')
    expect(plan.changes[0]!.patch.name).toBe('sa004 / new · Home')
    expect(plan.changes[1]!.patch.name).toBeUndefined()
    expect(plan).toMatchObject({ found: 2, missing: [], added: [] })
  })

  it('matches an old name such as Sa004Home to Home, both ways', () => {
    const there = planMountSwitch([frame('a', 'Home', '?screen=Sa004Home')], build('new', ['Home']))
    expect(detectMountUrl(there.changes[0]!.patch.html)).toBe('/api/mounts/apps/sa004/new/?screen=Home')
    const back = planMountSwitch([frame('a', 'Home', '?screen=Home', 'new')], build('old', ['Sa004Home']))
    expect(detectMountUrl(back.changes[0]!.patch.html)).toBe('/api/mounts/apps/sa004/old/?screen=Sa004Home')
  })

  it('does not take different screens for one: non-Latin names, or digits a separator tells apart', () => {
    for (const [shown, listed] of [
      ['Giỏ', 'Gi'],
      ['設定', 'ホーム'],
      ['Price-1.5', 'Price-15'],
      ['Step-1-2', 'Step-12'],
    ] as const) {
      const plan = planMountSwitch([frame('a', 'x', `?screen=${encodeURIComponent(shown)}`)], build('new', [listed]))
      expect(plan.missing).toEqual([{ frameId: 'a', screen: shown }])
    }
  })

  it('keeps one query on a build whose mount url already has one', () => {
    const target = { ...build('new'), mountUrl: '/api/mounts/apps/sa004/new/?v=2' }
    const plan = planMountSwitch([frame('a', 'Home', '?theme=dark&v=1&screen=Home')], target)
    expect(detectMountUrl(plan.changes[0]!.patch.html)).toBe('/api/mounts/apps/sa004/new/?v=2&theme=dark&screen=Home')
  })

  it('counts the branches of one app that the frames show', () => {
    const frames = [frame('a', 'A'), frame('b', 'B'), frame('c', 'C', '', 'next'), frame('d', 'D', '', 'x', 'shop')]
    expect([...mountBranches(frames, 'sa004')]).toEqual([
      ['old', 2],
      ['next', 1],
    ])
  })

  it('keeps a missing screen’s frame, says so in plain words, and restores it on the way back', () => {
    const frames = [frame('a', 'Paywall', '?screen=Paywall')]
    const gone = planMountSwitch(frames, build('new', ['Home']))
    const html = gone.changes[0]!.patch.html
    expect(detectMountUrl(html)).toBeNull()
    expect(html).toContain('Screen “Paywall” is not in sa004 / new.')
    expect(gone.missing).toEqual([{ frameId: 'a', screen: 'Paywall' }])
    expect(gone.added).toEqual(['Home'])

    const back = planMountSwitch(apply(frames, gone), build('old', ['Paywall']))
    expect(detectMountUrl(back.changes[0]!.patch.html)).toBe('/api/mounts/apps/sa004/old/?screen=Paywall')
    expect(back.missing).toEqual([])
  })

  it('offers only the screens no frame shows, and changes nothing on the branch already shown', () => {
    const plan = planMountSwitch([frame('a', 'Home', '?screen=Home')], build('old', ['Home', 'Loading']))
    expect(plan).toMatchObject({ found: 1, changes: [], added: ['Loading'] })
  })

  it('escapes a screen name in the missing message', () => {
    const plan = planMountSwitch([frame('a', 'x', '?screen=%3Cscript%3E')], build('new', ['Home']))
    expect(plan.changes[0]!.patch.html).not.toContain('<script>')
  })
})

describe('otherMountBranch', () => {
  it('names the other branch of the same app already shown, else nothing', () => {
    const frames = [frame('a', 'Home', '?screen=Home')]
    expect(otherMountBranch(frames, 'sa004', 'new')).toBe('old')
    expect(otherMountBranch(frames, 'sa004', 'old')).toBeUndefined()
    expect(otherMountBranch(frames, 'shop', 'new')).toBeUndefined()
  })
})
