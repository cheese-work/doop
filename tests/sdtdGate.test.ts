import { describe, it } from 'vitest'
// @ts-expect-error plain .mjs fixture module, no type declarations
import { sdtdGateCases } from './fixtures/sdtdGateFixtures.mjs'

describe('SDTD gate pack (xlab-verify & loc-budget)', () => {
  for (const tc of sdtdGateCases as Array<{ name: string; run: () => void }>) {
    it(tc.name, () => {
      tc.run()
    })
  }
})
