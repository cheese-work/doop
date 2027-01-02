import { performanceSample } from '../shared/canvasPerformance.ts'
import { getObject, putObject } from './storage.ts'
import { capture } from './analytics.ts'
type Receipt = NonNullable<ReturnType<typeof performanceSample>> & { at: number; build: string }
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
export async function listPerformanceBuilds() {
  return [...new Set((await readPerformance()).map(({ build }) => build))].sort()
}

export async function summarizePerformance(build: string) {
  const valuesByMetric = new Map<string, number[]>()
  for (const receipt of await readPerformance()) {
    if (receipt.build !== build) continue
    const sample = performanceSample(receipt)
    if (!sample) continue
    const { kind, rows } = sample
    const { frames, durationMs } = rows
    const gesture = kind === 'pan' || kind === 'zoom-in' || kind === 'zoom-out'
    const metrics =
      gesture && frames !== undefined && durationMs !== undefined && durationMs > 0
        ? { ...rows, fps: (frames * 1000) / durationMs }
        : rows
    for (const [metric, value] of Object.entries(metrics)) {
      if (!Number.isFinite(value)) continue
      const name = `${kind}.${metric}`
      const values = valuesByMetric.get(name) ?? []
      values.push(value)
      valuesByMetric.set(name, values)
    }
  }

  const metrics = Object.fromEntries(
    [...valuesByMetric].map(([name, values]) => {
      values.sort((a, b) => a - b)
      const count = values.length
      const median = values[Math.floor((count - 1) / 2)]! / 2 + values[Math.floor(count / 2)]! / 2
      return [name, { count, median, p95: values[Math.ceil(count * 0.95) - 1]! }]
    }),
  )
  return { build, metrics }
}

export function recordPerformance(input: unknown, build: string): Promise<boolean> {
  if (Date.now() - windowAt >= 1000) {
    windowAt = Date.now()
    samples = 0
  }
  const sample = performanceSample(input)
  if (!sample || pending >= 16 || ++samples > 16) return Promise.resolve(false)
  pending++
  const saving = queue.then(async () => {
    receipts ??= JSON.parse((await getObject('canvas-performance.json'))?.toString() ?? '[]') as Receipt[]
    receipts = retained([...receipts, { ...sample, build, at: Date.now() }])
    await putObject('canvas-performance.json', Buffer.from(JSON.stringify(receipts)), 'application/json')
    capture('performance', 'canvas_performance', { ...sample, build })
  })
  queue = saving.catch(() => {})
  return saving.then(() => true).finally(() => pending--)
}
