import { performanceSample } from '../shared/canvasPerformance.ts'
import { getObject, putObject } from './storage.ts'
import { capture } from './analytics.ts'
interface Receipt {
  at: number
  build: string
  kind: string
  rows: Record<string, number>
}
let receipts: Receipt[] | undefined
let queue = Promise.resolve()
let pending = 0
let windowAt = 0,
  samples = 0
const retained = (rows: Receipt[]) => rows.filter((r) => r.at > Date.now() - 7 * 86400000).slice(-2048)
export async function readPerformance(): Promise<Receipt[]> {
  await queue
  receipts ??= JSON.parse((await getObject('canvas-performance.json'))?.toString() ?? '[]') as Receipt[]
  return retained(receipts)
}
export function recordPerformance(input: unknown, build: string): Promise<boolean> {
  if (Date.now() - windowAt >= 1000) {
    windowAt = Date.now()
    samples = 0
  }
  const sample = performanceSample(input)
  if (!sample || pending >= 16 || ++samples > 16) return Promise.resolve(false)
  pending++
  const saving = queue
    .catch(() => {})
    .then(async () => {
      receipts ??= JSON.parse((await getObject('canvas-performance.json'))?.toString() ?? '[]') as Receipt[]
      receipts = retained([...receipts, { ...sample, build, at: Date.now() }])
      await putObject('canvas-performance.json', Buffer.from(JSON.stringify(receipts)), 'application/json')
      capture('performance', 'canvas_performance', { ...sample, build })
    })
  queue = saving.catch(() => {})
  return saving.then(() => true).finally(() => pending--)
}
