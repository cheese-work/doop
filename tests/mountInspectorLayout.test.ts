import { describe, expect, it } from 'vitest'
import {
  inspectorSections,
  isSizingMode,
  provenancePill,
  shortFieldLabel,
  SIZING_MODE_LABELS,
} from '../src/lib/mountInspectorLayout'
import type { MountNode, MountProp } from '../src/lib/neutralMountBridge'

const prop = (over: Partial<MountProp> = {}): MountProp => ({
  label: 'P',
  group: 'size_space',
  kind: 'number',
  value: 1,
  editable: true,
  ...over,
})
const node = (props: Record<string, MountProp>, over: Partial<MountNode> = {}): MountNode => ({
  id: 'n',
  name: 'N',
  kind: 'box',
  bounds: { x: 0, y: 0, width: 10, height: 10 },
  ownership: 'LOCAL',
  usedInCount: 1,
  props,
  children: [],
  ...over,
})

describe('inspectorSections', () => {
  it('folds the mount groups into Layout, Appearance and Typography, in that order', () => {
    const n = node({
      color: prop({ group: 'typography', kind: 'color' }),
      align: prop({ group: 'text_layout', kind: 'select' }),
      fill: prop({ group: 'visual', kind: 'color' }),
      padding: prop(),
    })
    expect(inspectorSections(n).map((s) => [s.id, s.label, s.keys])).toEqual([
      ['layout', 'Layout', ['padding']],
      ['appearance', 'Appearance', ['fill']],
      ['typography', 'Typography', ['color', 'align']],
    ])
  })

  it('drops sections that have no props', () => {
    expect(inspectorSections(node({ fill: prop({ group: 'visual' }) })).map((s) => s.id)).toEqual(['appearance'])
    expect(inspectorSections(node({}))).toEqual([])
  })
})

describe('field helpers', () => {
  it('shortens width and height to W and H and leaves other labels alone', () => {
    expect(shortFieldLabel('widthDp', prop({ label: 'Width' }))).toBe('W')
    expect(shortFieldLabel('width', prop({ label: 'Width' }))).toBe('W')
    expect(shortFieldLabel('heightDp', prop({ label: 'Height' }))).toBe('H')
    expect(shortFieldLabel('radius', prop({ label: 'Radius' }))).toBe('Radius')
  })

  it('recognises the Hug / Fill / Fixed sizing modes', () => {
    const options = ['wrapContent', 'matchParent', 'fixed']
    expect(isSizingMode('widthMode', prop({ kind: 'select', options }))).toBe(true)
    expect(isSizingMode('heightMode', prop({ kind: 'select', options }))).toBe(true)
    expect(isSizingMode('align', prop({ kind: 'select', options: ['left', 'center'] }))).toBe(false)
    expect(isSizingMode('heightMode', prop({ kind: 'select', options: ['weird'] }))).toBe(false)
    expect(SIZING_MODE_LABELS).toEqual({ wrapContent: 'Hug', matchParent: 'Fill', fixed: 'Fixed' })
  })
})

describe('provenancePill', () => {
  const origin = (o: NonNullable<MountProp['provenance']>['origin']): MountProp =>
    prop({ provenance: { origin: o, summary: 's', chain: [] } })
  it('is Token for a theme token or a shared token', () => {
    expect(provenancePill('LOCAL', origin('THEME_TOKEN'))).toBe('Token')
    expect(provenancePill('SHARED_TOKEN', prop())).toBe('Token')
  })
  it('is Shared for a shared component or a repeated instance', () => {
    expect(provenancePill('SHARED_COMPONENT', prop())).toBe('Shared')
    expect(provenancePill('REPEATED_INSTANCE', origin('INLINE_LITERAL'))).toBe('Shared')
  })
  it('is Local otherwise', () => {
    expect(provenancePill('LOCAL', origin('INLINE_LITERAL'))).toBe('Local')
    expect(provenancePill('LOCAL', origin('LIVE_OVERRIDE'))).toBe('Local')
    expect(provenancePill('COMPUTED', prop())).toBe('Local')
  })
})
