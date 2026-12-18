import { sha256Hex } from './sha256'

/* The A2UI v0.9.1 ∩ React v1.0 common surface this host renders: a deliberately
   small subset. Anything outside it is rejected, never approximated. */
export const CARD_VERSION = '0.9.1'

export const CARD_LIMITS = {
  /** Serialized payload size in UTF-8 bytes. */
  maxBytes: 16 * 1024,
  /** Root is depth 1. */
  maxDepth: 4,
  maxNodes: 32,
  maxChildren: 16,
} as const

export type PropKind = 'text' | 'actionUri'
export interface PropSpec {
  kind: PropKind
  required: boolean
  maxLength: number
}
export interface ComponentSpec {
  /** Containers take `children`; leaves take none. */
  container: boolean
  props: Record<string, PropSpec>
}

export const CATALOG: Readonly<Record<string, ComponentSpec>> = {
  Column: { container: true, props: {} },
  Row: { container: true, props: {} },
  Text: { container: false, props: { text: { kind: 'text', required: true, maxLength: 280 } } },
  PromoBanner: {
    container: false,
    props: {
      title: { kind: 'text', required: true, maxLength: 120 },
      body: { kind: 'text', required: false, maxLength: 280 },
      ctaLabel: { kind: 'text', required: false, maxLength: 40 },
      actionUri: { kind: 'actionUri', required: false, maxLength: 2048 },
    },
  },
}

/* Keys are emitted in sorted order so the digest depends on the catalog only. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`
  }
  return JSON.stringify(value)
}
export const canonicalJson = canonical

export const CARD_CATALOG_DIGEST = `sha256:${sha256Hex(canonical({ version: CARD_VERSION, components: CATALOG }))}`
