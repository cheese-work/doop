/* The Inspector's layout rules for a mounted node, kept pure: which section a prop sits in, how a field is
   labelled, which selects are sizing modes, and which provenance pill a prop wears. */
import { type MountNode, type MountOwnership, type MountProp, type MountPropGroup } from './neutralMountBridge'

export type InspectorSectionId = 'layout' | 'appearance' | 'typography'
export type ProvenancePill = 'Token' | 'Shared' | 'Local'

const SECTIONS: readonly { id: InspectorSectionId; label: string; groups: readonly MountPropGroup[] }[] = [
  { id: 'layout', label: 'Layout', groups: ['size_space'] },
  { id: 'appearance', label: 'Appearance', groups: ['visual'] },
  { id: 'typography', label: 'Typography', groups: ['typography', 'text_layout'] },
]

/** The prop keys of a node under the Inspector's sections (Modifiers is the ordered stack, drawn apart). */
export function inspectorSections(node: MountNode): { id: InspectorSectionId; label: string; keys: string[] }[] {
  return SECTIONS.map((s) => ({
    id: s.id,
    label: s.label,
    keys: Object.keys(node.props).filter((k) => s.groups.includes(node.props[k]!.group)),
  })).filter((s) => s.keys.length > 0)
}

export const SIZING_MODE_LABELS: Record<string, string> = { wrapContent: 'Hug', matchParent: 'Fill', fixed: 'Fixed' }

/** A `select` whose every option is a sizing mode: drawn as the Hug | Fill | Fixed pills. */
export function isSizingMode(key: string, prop: MountProp): boolean {
  return (
    prop.kind === 'select' &&
    /(?:width|height)mode$/i.test(key) &&
    (prop.options ?? []).length > 0 &&
    (prop.options ?? []).every((o) => o in SIZING_MODE_LABELS)
  )
}

/** The label above a compact field: W and H for the box size, the prop's own label otherwise. */
export function shortFieldLabel(key: string, prop: MountProp): string {
  if (/^width(?:dp)?$/i.test(key)) return 'W'
  if (/^height(?:dp)?$/i.test(key)) return 'H'
  return prop.label
}

/** Where a value comes from, in the three words a designer reads: a design Token, a Shared component, or Local. */
export function provenancePill(ownership: MountOwnership, prop: MountProp): ProvenancePill {
  if (prop.provenance?.origin === 'THEME_TOKEN' || ownership === 'SHARED_TOKEN') return 'Token'
  if (ownership === 'SHARED_COMPONENT' || ownership === 'REPEATED_INSTANCE') return 'Shared'
  return 'Local'
}
