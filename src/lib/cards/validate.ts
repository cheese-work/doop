import { safeRelativeTarget } from '../safeTarget'
import { CARD_CATALOG_DIGEST, CARD_LIMITS, CARD_VERSION, CATALOG, canonicalJson, type PropSpec } from './catalog'

export interface CardNode {
  type: string
  props: Record<string, string>
  children: CardNode[]
}
export interface Card {
  version: typeof CARD_VERSION
  catalogDigest: string
  root: CardNode
}

export type RejectCode =
  | 'payload_too_large'
  | 'invalid_json'
  | 'invalid_shape'
  | 'unsupported_version'
  | 'catalog_digest_mismatch'
  | 'unknown_component'
  | 'max_depth_exceeded'
  | 'too_many_nodes'
  | 'invalid_props'
  | 'untrusted_action_uri'

export interface Rejection {
  ok: false
  code: RejectCode
  path: string
  message: string
}
export type CardResult = { ok: true; card: Card } | Rejection

export interface ValidateOptions {
  /** Hostnames an `https:` action URI may point at. Same-origin relative paths always pass. */
  allowedActionHosts?: readonly string[]
}

class Reject extends Error {
  constructor(
    readonly code: RejectCode,
    readonly path: string,
    message: string,
  ) {
    super(message)
  }
}

const fail = (code: RejectCode, path: string, message: string): never => {
  throw new Reject(code, path, message)
}
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const hasControlChars = (s: string) => [...s].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)
const byteLength = (s: string) => new TextEncoder().encode(s).length

function checkActionUri(raw: string, hosts: readonly string[], path: string): string {
  const deny = () => fail('untrusted_action_uri', path, 'action URI is not on the trusted list')
  if (raw === '' || hasControlChars(raw) || raw !== raw.trim()) return deny()
  if (raw.startsWith('/')) return safeRelativeTarget(raw) ?? deny()
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return deny()
  }
  if (url.protocol !== 'https:' || url.username || url.password) return deny()
  if (!hosts.includes(url.hostname)) return deny()
  return raw
}

function checkProp(name: string, spec: PropSpec, value: unknown, hosts: readonly string[], path: string): string {
  if (typeof value !== 'string') return fail('invalid_props', path, `${name} must be a string`)
  if (value.length > spec.maxLength) return fail('invalid_props', path, `${name} is too long`)
  if (spec.kind === 'actionUri') return checkActionUri(value, hosts, path)
  return value
}

function checkNode(
  raw: unknown,
  depth: number,
  counter: { n: number },
  hosts: readonly string[],
  path: string,
): CardNode {
  if (depth > CARD_LIMITS.maxDepth) fail('max_depth_exceeded', path, 'card is nested too deeply')
  if (++counter.n > CARD_LIMITS.maxNodes) fail('too_many_nodes', path, 'card has too many nodes')
  if (!isRecord(raw)) return fail('invalid_shape', path, 'node must be an object')
  for (const key of Object.keys(raw)) {
    if (key !== 'type' && key !== 'props' && key !== 'children') fail('invalid_shape', path, `unexpected key ${key}`)
  }
  const type = raw.type
  if (typeof type !== 'string' || !Object.hasOwn(CATALOG, type)) {
    return fail('unknown_component', path, 'component type is not in the catalog')
  }
  const spec = CATALOG[type]
  if (!spec) return fail('unknown_component', path, 'component type is not in the catalog')

  const rawProps = raw.props ?? {}
  if (!isRecord(rawProps)) return fail('invalid_props', path, 'props must be an object')
  const props: Record<string, string> = {}
  for (const [key, value] of Object.entries(rawProps)) {
    const propSpec = Object.hasOwn(spec.props, key) ? spec.props[key] : undefined
    if (!propSpec) return fail('invalid_props', path, `${type} has no prop ${key}`)
    props[key] = checkProp(key, propSpec, value, hosts, `${path}.props.${key}`)
  }
  for (const [key, p] of Object.entries(spec.props)) {
    if (p.required && !Object.hasOwn(props, key)) fail('invalid_props', path, `${type} requires ${key}`)
  }

  const rawChildren = raw.children ?? []
  if (!Array.isArray(rawChildren)) return fail('invalid_shape', path, 'children must be an array')
  if (rawChildren.length > 0 && !spec.container) fail('invalid_shape', path, `${type} takes no children`)
  if (rawChildren.length > CARD_LIMITS.maxChildren) fail('too_many_nodes', path, 'too many children')
  const children = rawChildren.map((c, i) => checkNode(c, depth + 1, counter, hosts, `${path}.children[${i}]`))
  return { type, props, children }
}

/** Validates an untrusted card payload (object or JSON text). Never throws; any doubt is a rejection. */
export function validateCard(input: unknown, options: ValidateOptions = {}): CardResult {
  try {
    let value = input
    if (typeof input === 'string') {
      if (byteLength(input) > CARD_LIMITS.maxBytes) fail('payload_too_large', '$', 'payload exceeds the size limit')
      try {
        value = JSON.parse(input)
      } catch {
        return fail('invalid_json', '$', 'payload is not valid JSON')
      }
    } else {
      let text: string | undefined
      try {
        text = JSON.stringify(input)
      } catch {
        return fail('invalid_shape', '$', 'payload is not serializable')
      }
      if (text === undefined) return fail('invalid_shape', '$', 'payload is not serializable')
      if (byteLength(text) > CARD_LIMITS.maxBytes) fail('payload_too_large', '$', 'payload exceeds the size limit')
    }
    if (!isRecord(value)) return fail('invalid_shape', '$', 'payload must be an object')
    for (const key of Object.keys(value)) {
      if (key !== 'version' && key !== 'catalogDigest' && key !== 'root')
        fail('invalid_shape', '$', `unexpected key ${key}`)
    }
    if (value.version !== CARD_VERSION) fail('unsupported_version', '$.version', 'unsupported card version')
    if (value.catalogDigest !== CARD_CATALOG_DIGEST) {
      fail('catalog_digest_mismatch', '$.catalogDigest', 'catalog digest does not match this host')
    }
    const root = checkNode(value.root, 1, { n: 0 }, options.allowedActionHosts ?? [], '$.root')
    return { ok: true, card: { version: CARD_VERSION, catalogDigest: CARD_CATALOG_DIGEST, root } }
  } catch (e) {
    if (e instanceof Reject) return { ok: false, code: e.code, path: e.path, message: e.message }
    return { ok: false, code: 'invalid_shape', path: '$', message: 'payload could not be validated' }
  }
}

/** Freeze: canonical, validator-checked text of a card, portable to a plain (non-A2UI) renderer. */
export function freezeCard(card: Card): string {
  return canonicalJson(card)
}

/** Thaw: re-enters through the same validator, so a tampered freeze fails closed. */
export function thawCard(frozen: string, options: ValidateOptions = {}): CardResult {
  return validateCard(frozen, options)
}
