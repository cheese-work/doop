import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  CARD_CATALOG_DIGEST,
  CARD_LIMITS,
  CARD_VERSION,
  freezeCard,
  sha256Hex,
  thawCard,
  validateCard,
} from '../src/lib/cards'

const OPTS = { allowedActionHosts: ['promo.example.com'] }

function banner(over: Record<string, unknown> = {}) {
  return {
    type: 'PromoBanner',
    props: {
      title: 'Spring sale',
      body: 'Save today',
      ctaLabel: 'Open',
      actionUri: 'https://promo.example.com/spring',
      ...over,
    },
  }
}
function card(root: unknown, digest: string = CARD_CATALOG_DIGEST) {
  return { version: CARD_VERSION, catalogDigest: digest, root }
}
function nest(depth: number): unknown {
  let node: unknown = banner()
  for (let i = 1; i < depth; i++) node = { type: 'Column', children: [node] }
  return node
}

describe('neutral card host: fail-closed security cases', () => {
  it('accepts a well-formed Promo Banner (control)', () => {
    const r = validateCard(card(banner()), OPTS)
    expect(r.ok).toBe(true)
  })

  it('(a) rejects an unknown component type', () => {
    const r = validateCard(card({ type: 'Iframe', props: { title: 'x' } }), OPTS)
    expect(r).toMatchObject({ ok: false, code: 'unknown_component' })
  })

  it('(b) rejects excessive nesting depth', () => {
    expect(validateCard(card(nest(CARD_LIMITS.maxDepth)), OPTS).ok).toBe(true)
    const r = validateCard(card(nest(CARD_LIMITS.maxDepth + 1)), OPTS)
    expect(r).toMatchObject({ ok: false, code: 'max_depth_exceeded' })
  })

  it('(c) rejects an oversized payload before parsing it', () => {
    const big = JSON.stringify(card(banner({ body: 'x'.repeat(CARD_LIMITS.maxBytes) })))
    expect(validateCard(big, OPTS)).toMatchObject({ ok: false, code: 'payload_too_large' })
    expect(validateCard(JSON.parse(big), OPTS)).toMatchObject({ ok: false, code: 'payload_too_large' })
    // not valid JSON, but oversize is reported first: it is never parsed
    expect(validateCard('{'.repeat(CARD_LIMITS.maxBytes + 1), OPTS)).toMatchObject({ code: 'payload_too_large' })
  })

  it.each([
    ['javascript scheme', 'javascript:alert(1)'],
    ['data scheme', 'data:text/html,<script>1</script>'],
    ['plain http', 'http://promo.example.com/a'],
    ['host not allowlisted', 'https://evil.example.net/a'],
    ['lookalike host', 'https://promo.example.com.evil.net/a'],
    ['userinfo trick', 'https://promo.example.com@evil.net/a'],
    ['protocol-relative', '//evil.net/a'],
    ['backslash relative', '/\\evil.net'],
    ['control character', 'https://promo.example.com/a\n'],
    ['empty', ''],
  ])('(d) rejects an untrusted action URI: %s', (_name, uri) => {
    const r = validateCard(card(banner({ actionUri: uri })), OPTS)
    expect(r).toMatchObject({ ok: false, code: 'untrusted_action_uri' })
  })

  it('(d) accepts allowlisted https and same-origin relative action URIs', () => {
    expect(validateCard(card(banner({ actionUri: 'https://promo.example.com/x?y=1' })), OPTS).ok).toBe(true)
    expect(validateCard(card(banner({ actionUri: '/c/abc' })), OPTS).ok).toBe(true)
    // no allowlist configured: only relative targets pass
    expect(validateCard(card(banner()), {})).toMatchObject({ ok: false, code: 'untrusted_action_uri' })
  })

  it('(e) rejects a catalogDigest mismatch', () => {
    const r = validateCard(card(banner(), 'sha256:' + '0'.repeat(64)), OPTS)
    expect(r).toMatchObject({ ok: false, code: 'catalog_digest_mismatch' })
    expect(validateCard({ version: CARD_VERSION, root: banner() }, OPTS)).toMatchObject({
      code: 'catalog_digest_mismatch',
    })
  })

  it('rejects unknown props, wrong version, invalid JSON and prototype keys', () => {
    expect(validateCard(card(banner({ onclick: 'x' })), OPTS)).toMatchObject({ code: 'invalid_props' })
    expect(validateCard({ ...card(banner()), version: '0.8' }, OPTS)).toMatchObject({ code: 'unsupported_version' })
    expect(validateCard('not json', OPTS)).toMatchObject({ code: 'invalid_json' })
    expect(validateCard('{"__proto__":{"x":1},"version":"0.9.1"}', OPTS).ok).toBe(false)
    expect(validateCard(null, OPTS).ok).toBe(false)
  })
})

describe('catalog digest and Freeze/Thaw', () => {
  it('sha256Hex matches node:crypto', () => {
    for (const s of ['', 'abc', 'é'.repeat(100), 'x'.repeat(1000)]) {
      expect(sha256Hex(s)).toBe(createHash('sha256').update(s, 'utf8').digest('hex'))
    }
  })

  it('freeze output thaws back to the same card, and a tampered freeze fails closed', () => {
    const r = validateCard(card(banner()), OPTS)
    if (!r.ok) throw new Error('control failed')
    const frozen = freezeCard(r.card)
    const thawed = thawCard(frozen, OPTS)
    expect(thawed).toEqual(r)
    expect(thawCard(frozen.replace('Spring sale', 'x'.repeat(500)), OPTS).ok).toBe(false)
    expect(thawCard(frozen.replace(CARD_CATALOG_DIGEST, 'sha256:bad'), OPTS).ok).toBe(false)
  })
})
