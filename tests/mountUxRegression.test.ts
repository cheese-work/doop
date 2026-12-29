import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { parseStaticMountTarget } from '../shared/mountApps'
import {
  addMountStackItem,
  applyMountMessage,
  emptyMountState,
  mountFrameHtml,
  mountTextPropKey,
  registerMountWindow,
  removeMountStackItem,
  reorderMountStack,
  resetMountBridgeForTests,
  setMountEnv,
  setMountPlayback,
  toggleMountStackItem,
  type MountNode,
  type MountStackItem,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
import { finishMountBoot, requestMountBoot, resetMountBootForTests } from '../src/lib/mountBootQueue'
import { MAX_LIVE_MOUNTS } from '../src/lib/frameCulling'
import {
  MAX_DESKTOP_LIVE_MOUNTS,
  acquireDesktopLiveSlot,
  desktopLiveSlotCount,
  hasDesktopLiveSlot,
  resetDesktopLiveSlotsForTests,
} from '../src/components/NeutralMountFrame'

function makeNode(overrides: Partial<MountNode> = {}): MountNode {
  return {
    id: 'n1',
    name: 'Node 1',
    kind: 'Box',
    bounds: { x: 10, y: 20, width: 120, height: 48 },
    ownership: 'LOCAL',
    usedInCount: 1,
    props: {},
    children: [],
    ...overrides,
  }
}

describe('mount UX regression suite', () => {
  const postMessage = vi.fn()
  const fakeWin = { postMessage } as unknown as Window

  beforeEach(() => {
    postMessage.mockReset()
    resetMountBridgeForTests()
    useStore.setState({
      canvas: {
        id: 'c1',
        name: 'Test Canvas',
        pages: [{ id: 'p1', name: 'Page 1' }],
        frames: [
          {
            id: 'f1',
            name: 'Frame 1',
            x: 0,
            y: 0,
            width: 390,
            height: 844,
            html: mountFrameHtml('https://example.local/api/mounts/?preview=Test'),
            pageId: 'p1',
          },
        ],
      } as never,
      mountFrames: {},
      selectedIds: ['f1'],
      selectedElement: null,
    })
    registerMountWindow('f1', fakeWin)
  })

  it('rejects media URL props and full-frame containers in mountTextPropKey (double-click safety)', () => {
    const videoNode = makeNode({
      id: 'video-root',
      kind: 'VideoPlayer',
      bounds: { x: 0, y: 0, width: 390, height: 844 },
      props: {
        videoUrl: {
          label: 'Video URL',
          group: 'visual',
          kind: 'text',
          value: 'https://x/showcase/sample-reel.mp4',
          editable: true,
        },
      },
    })
    expect(mountTextPropKey(videoNode)).toBeNull()

    const smallUrlNode = makeNode({
      id: 'img-1',
      kind: 'Image',
      bounds: { x: 0, y: 0, width: 80, height: 80 },
      props: {
        src: { label: 'Source', group: 'visual', kind: 'text', value: '/assets/logo.png', editable: true },
      },
    })
    expect(mountTextPropKey(smallUrlNode)).toBeNull()

    const titleNode = makeNode({
      id: 'title-1',
      kind: 'Text',
      bounds: { x: 16, y: 24, width: 200, height: 32 },
      props: {
        title: { label: 'Title', group: 'text_layout', kind: 'text', value: 'Hello world', editable: true },
      },
    })
    expect(mountTextPropKey(titleNode)).toBe('title')
  })

  it('seeds mountFrames synchronously on fast cached mount:ready/mount:tree after canvas switch (no empty frame)', () => {
    expect(useStore.getState().mountFrames.f1).toBeUndefined()
    applyMountMessage('f1', {
      type: 'mount:tree',
      revision: 1,
      nodes: [makeNode({ id: 'hero', name: 'HeroCard' })],
    })
    const st = useStore.getState().mountFrames.f1
    expect(st).toBeDefined()
    expect(st?.nodes).toHaveLength(1)
    expect(st?.nodes[0]?.id).toBe('hero')
  })

  it('preserves user Pause and Theme/Font state across mount:ready and re-syncs the mount', () => {
    useStore.getState().setMountFrame('f1', {
      ...emptyMountState('https://example.local/api/mounts/?preview=Anim'),
      ready: true,
      capabilities: ['env', 'playback'],
    })
    setMountPlayback('f1', { paused: true, rate: 0.5 })
    setMountEnv('f1', { theme: 'dark', fontScale: 1.25 })
    postMessage.mockClear()

    applyMountMessage('f1', {
      type: 'mount:ready',
      preview: 'Anim',
      viewport: { width: 390, height: 844 },
      capabilities: ['env', 'playback'],
      env: { theme: 'light', fontScale: 1 },
      playback: { paused: false, rate: 1, frameTimeMs: 0 },
    })

    const st = useStore.getState().mountFrames.f1!
    expect(st.playback.paused).toBe(true)
    expect(st.playback.rate).toBe(0.5)
    expect(st.env.theme).toBe('dark')
    expect(st.env.fontScale).toBe(1.25)
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'host:setPlayback', paused: true, rate: 0.5 }),
      '*',
    )
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'host:setEnv', theme: 'dark', fontScale: 1.25 }),
      '*',
    )
  })

  it('auto-derives shared components from SHARED_COMPONENT tree nodes when mount omits components list', () => {
    useStore.getState().setMountFrame('f1', emptyMountState('https://example.local/api/mounts/?preview=Paywall'))
    applyMountMessage('f1', {
      type: 'mount:tree',
      revision: 1,
      nodes: [
        makeNode({
          id: 'card-a',
          name: 'PlanCard A',
          kind: 'PlanCard',
          sourceRef: 'ui/PlanCard.kt:12',
          ownership: 'SHARED_COMPONENT',
          usedInCount: 6,
        }),
        makeNode({
          id: 'card-b',
          name: 'PlanCard B',
          kind: 'PlanCard',
          sourceRef: 'ui/PlanCard.kt:12',
          ownership: 'SHARED_COMPONENT',
          usedInCount: 6,
        }),
      ],
    })
    const comps = useStore.getState().mountFrames.f1!.components
    expect(comps).toHaveLength(1)
    expect(comps[0]?.name).toBe('PlanCard')
    expect(comps[0]?.instanceCount).toBe(6)
    expect(comps[0]?.instanceNodeIds).toEqual(['card-a', 'card-b'])
  })

  it('optimistically reorders, adds, toggles, and removes modifiers and preserves order across same-revision tree polls', () => {
    const stack: MountStackItem[] = [
      {
        id: 'm1',
        catalogId: 'std.shadow',
        name: 'shadow',
        category: 'standard' as const,
        args: { elevation: 12 },
        enabled: true,
        editable: true,
      },
      {
        id: 'm2',
        catalogId: 'std.clip',
        name: 'clip',
        category: 'standard' as const,
        args: { radius: 16 },
        enabled: true,
        editable: true,
      },
      {
        id: 'm3',
        catalogId: 'std.padding',
        name: 'padding',
        category: 'standard' as const,
        args: { dp: 8 },
        enabled: true,
        editable: true,
      },
    ]
    useStore.getState().setMountFrame('f1', {
      ...emptyMountState('https://example.local/api/mounts/?preview=Hero'),
      ready: true,
      revision: 5,
      stackCatalog: {
        label: 'Modifiers',
        items: [{ id: 'custom.neonGlow', name: 'neonGlow', category: 'custom', defaultArgs: { color: '#ec4899' } }],
      },
      nodes: [makeNode({ id: 'hero', stack })],
    })

    expect(reorderMountStack('f1', 'hero', ['m3', 'm1', 'm2'])).toBe(true)
    expect(useStore.getState().mountFrames.f1!.nodes[0]!.stack!.map((i) => i.id)).toEqual(['m3', 'm1', 'm2'])

    // Same-revision poll from Wasm must NOT clobber optimistic reorder
    applyMountMessage('f1', {
      type: 'mount:tree',
      revision: 5,
      nodes: [makeNode({ id: 'hero', stack })],
    })
    expect(useStore.getState().mountFrames.f1!.nodes[0]!.stack!.map((i) => i.id)).toEqual(['m3', 'm1', 'm2'])

    // Add, toggle, and remove also update immediately
    expect(addMountStackItem('f1', 'hero', 'custom.neonGlow')).toBe(true)
    const afterAdd = useStore.getState().mountFrames.f1!.nodes[0]!.stack!
    expect(afterAdd).toHaveLength(4)
    expect(afterAdd[3]?.name).toBe('neonGlow')

    expect(toggleMountStackItem('f1', 'hero', 'm1', false)).toBe(true)
    expect(useStore.getState().mountFrames.f1!.nodes[0]!.stack!.find((i) => i.id === 'm1')?.enabled).toBe(false)

    expect(removeMountStackItem('f1', 'hero', 'm2')).toBe(true)
    expect(useStore.getState().mountFrames.f1!.nodes[0]!.stack!.map((i) => i.id)).not.toContain('m2')

    // Newer authoritative revision replaces optimistic override cleanly
    applyMountMessage('f1', {
      type: 'mount:tree',
      revision: 6,
      nodes: [makeNode({ id: 'hero', stack: [stack[1]!] })],
    })
    expect(useStore.getState().mountFrames.f1!.nodes[0]!.stack!.map((i) => i.id)).toEqual(['m2'])
  })

  it('bypasses screen-level static backdrop for component pop-outs (?component=...)', () => {
    expect(parseStaticMountTarget('/api/mounts/?preview=TemplateHomePreview')).toEqual({
      dir: '/api/mounts/',
      key: 'TemplateHomePreview',
    })
    expect(parseStaticMountTarget('/api/mounts/?preview=TemplateHomePreview&component=ProductBanner')).toBeNull()
  })

  it('strictly enforces MAX_DESKTOP_LIVE_MOUNTS (every mount culling keeps) via LRU eviction', () => {
    const n = MAX_DESKTOP_LIVE_MOUNTS
    expect(n).toBe(MAX_LIVE_MOUNTS)
    resetDesktopLiveSlotsForTests()
    for (let i = 1; i <= n; i++) {
      expect(acquireDesktopLiveSlot(`frame-${i}`, true)).toBe(true)
    }
    expect(desktopLiveSlotCount()).toBe(n)
    expect(hasDesktopLiveSlot('frame-1')).toBe(true)

    // one request past the cap must evict the oldest (frame-1) so the active count never exceeds it
    expect(acquireDesktopLiveSlot(`frame-${n + 1}`, true)).toBe(true)
    expect(desktopLiveSlotCount()).toBe(n)
    expect(hasDesktopLiveSlot('frame-1')).toBe(false)
    expect(hasDesktopLiveSlot(`frame-${n + 1}`)).toBe(true)

    // Pinning every active slot refuses one more request rather than exceeding the cap
    const pinned = new Set<string>()
    for (let i = 2; i <= n + 1; i++) pinned.add(`frame-${i}`)
    expect(acquireDesktopLiveSlot(`frame-${n + 2}`, true, pinned)).toBe(false)
    expect(desktopLiveSlotCount()).toBe(n)
    expect(hasDesktopLiveSlot(`frame-${n + 2}`)).toBe(false)
  })

  it('keeps an in-flight mount when a ready mount can give its slot to the next frame', async () => {
    resetDesktopLiveSlotsForTests()
    resetMountBootForTests()
    onTestFinished(resetMountBootForTests)
    requestMountBoot('ready', 0)
    await Promise.resolve()
    finishMountBoot('ready', true)
    requestMountBoot('booting', 1)
    await Promise.resolve()

    expect(acquireDesktopLiveSlot('booting|/booting', true)).toBe(true)
    expect(acquireDesktopLiveSlot('ready|/ready', true)).toBe(true)
    expect(acquireDesktopLiveSlot('next|/next', true)).toBe(true)

    expect(hasDesktopLiveSlot('booting|/booting')).toBe(true)
    expect(hasDesktopLiveSlot('ready|/ready')).toBe(false)
    expect(desktopLiveSlotCount()).toBe(MAX_DESKTOP_LIVE_MOUNTS)
  })

  it('never lets go of the focused frame for another page, however long it has been live (RC-301)', () => {
    resetDesktopLiveSlotsForTests()
    useStore.setState({ selectedId: 'focus' })
    expect(acquireDesktopLiveSlot('focus|/a', true)).toBe(true)
    for (let i = 0; i < MAX_DESKTOP_LIVE_MOUNTS + 2; i++) {
      expect(acquireDesktopLiveSlot(`f${i}|/a`, true)).toBe(true)
      expect(hasDesktopLiveSlot('focus|/a')).toBe(true)
    }
    expect(desktopLiveSlotCount()).toBe(MAX_DESKTOP_LIVE_MOUNTS)
    useStore.setState({ selectedId: null })
  })
})
