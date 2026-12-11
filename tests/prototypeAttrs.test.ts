import { expect, it } from 'vitest'
import { DOOP_ATTR } from '../shared/doopAttrs.ts'
import { PROTO_ATTRS } from '../shared/prototype.ts'

it('retains the fork prototype attribute names', () => {
  expect(PROTO_ATTRS).toEqual({
    on: DOOP_ATTR.on,
    action: DOOP_ATTR.action,
    transition: DOOP_ATTR.transition,
    duration: DOOP_ATTR.duration,
    interactions: DOOP_ATTR.interactions,
  })
})
