/* `bun run test:clean`: what every test run sweeps at its start (tests/leftovers.ts), on demand,
   for a backlog of killed runs' Chromiums and temp folders. */
import { sweepLeftovers } from '../tests/leftovers.ts'

console.log('[tests] looking for what killed test runs left behind...')
await sweepLeftovers()
