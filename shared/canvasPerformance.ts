import { allowedProperties } from './analyticsAllowlist.ts'
const PERF_KINDS = ['load', 'screen', 'pan', 'zoom-in', 'zoom-out'] as const
export type PerfKind = (typeof PERF_KINDS)[number]
const METRICS =
  /^(visible|live|pictures|grey|loading|firstPictureMs|allPicturesMs|bootMs|firstFrameMs|frames|durationMs|maxMs|stalls)$/
export function performanceSample(value: unknown): { kind: PerfKind; rows: Record<string, number> } | null {
  if (!value || typeof value !== 'object') return null
  const { kind, rows } = value as Record<string, unknown>
  if (!PERF_KINDS.includes(kind as PerfKind) || !rows || typeof rows !== 'object' || Array.isArray(rows)) return null
  const entries = Object.entries(rows)
  if (
    !entries.length ||
    entries.some(([k, v]) => !METRICS.test(k) || typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e9)
  )
    return null
  return allowedProperties({ kind, rows }) as { kind: PerfKind; rows: Record<string, number> }
}
