import type { SourceRef } from '../../shared/types'
import type { NonEditableOverrideBadge } from './cooperBridge'
import type { OverrideProperty, RenderResponse, TelemetryRecord, ThemeMode } from './cooperContract'

export const COOPER_SELECTOR_PREFIX = 'cooper:'

export type AndroidUiMode = 'UI_MODE_NIGHT_NO' | 'UI_MODE_NIGHT_YES'

export type ComposeTokenGroup = 'color' | 'spacing' | 'radius' | 'other'

export interface NormalizedComposeToken {
  rawKey: string
  displayKey: string
  value: string
  group: ComposeTokenGroup
  isColor: boolean
}

export interface CooperFrameState {
  previewId: string
  workerBaseUrl: string
  canvasId?: string
  themeMode: ThemeMode
  commitSha: string
  dirtyTree: boolean
  imageWidthPx: number
  imageHeightPx: number
  renderPngBase64: string
  sourceRefs: SourceRef[]
  /** Known file SHA-256 digests keyed by source file path for fail-closed overrides. */
  fileSha256ByPath: Record<string, string>
  /** Last fail-closed non-editable rejection badge keyed by composable nodeId. */
  overrideBadgeByNodeId: Record<string, NonEditableOverrideBadge>
  /** Successfully applied OWNED overrides keyed by nodeId -> property -> value. */
  appliedOverridesByNodeId: Record<string, Partial<Record<OverrideProperty, string>>>
  /** Last recorded fast-path override latency (ms) per nodeId. */
  overrideFastPathMsByNodeId: Record<string, number>
  telemetry: TelemetryRecord
}

export function cooperSelectorForNode(nodeId: string): string {
  return `${COOPER_SELECTOR_PREFIX}${nodeId}`
}

export function isCooperSelector(selector: string | null | undefined): boolean {
  return typeof selector === 'string' && selector.startsWith(COOPER_SELECTOR_PREFIX)
}

export function parseCooperNodeId(selector: string | null | undefined): string | null {
  if (!isCooperSelector(selector)) return null
  const nodeId = selector!.slice(COOPER_SELECTOR_PREFIX.length)
  return nodeId.length > 0 ? nodeId : null
}

export function sourceRefBasename(file: string): string {
  const parts = file.split(/[\\/]/)
  return parts.at(-1) || file
}

export function formatSourceRef(ref: SourceRef): string {
  return `${sourceRefBasename(ref.file)}:${ref.line} · ${ref.composable}`
}

export function sourceRefDisplayRect(
  ref: SourceRef,
  displayWidth: number,
  displayHeight: number,
): { x: number; y: number; width: number; height: number } {
  const scaleX = ref.imageWidthPx > 0 ? displayWidth / ref.imageWidthPx : 1
  const scaleY = ref.imageHeightPx > 0 ? displayHeight / ref.imageHeightPx : 1
  const x = ref.boundsPx.left * scaleX
  const y = ref.boundsPx.top * scaleY
  const width = Math.max(1, (ref.boundsPx.right - ref.boundsPx.left) * scaleX)
  const height = Math.max(1, (ref.boundsPx.bottom - ref.boundsPx.top) * scaleY)
  return { x, y, width, height }
}

export function renderComposeDataUrl(renderPngBase64: string): string {
  return renderPngBase64.startsWith('data:') ? renderPngBase64 : `data:image/png;base64,${renderPngBase64}`
}

export function androidUiModeLabel(mode: ThemeMode): AndroidUiMode {
  return mode === 'dark' ? 'UI_MODE_NIGHT_YES' : 'UI_MODE_NIGHT_NO'
}

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i

export function isHexColorValue(value: string): boolean {
  return HEX_COLOR_RE.test(value.trim())
}

/**
 * Normalize both dotted keys (`color.primary.light`) and Kotlin property names
 * (`TemplateLightPrimary`) into a consistent dotted display label without
 * mutating the underlying TokenPayload keys.
 */
export function formatComposeTokenKey(rawKey: string): string {
  const trimmed = rawKey.trim()
  if (!trimmed || trimmed.includes('.')) return trimmed
  const segmented = trimmed
    .replace(/([a-z0-9])([A-Z])/g, '$1.$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1.$2')
    .replace(/[_\s-]+/g, '.')
    .toLowerCase()
  return segmented
}

export function normalizeComposeTokenEntry(rawKey: string, value: string): NormalizedComposeToken {
  const displayKey = formatComposeTokenKey(rawKey)
  const lowerKey = displayKey.toLowerCase()
  const trimmedValue = value.trim()
  const isColor = isHexColorValue(trimmedValue)
  let group: ComposeTokenGroup = 'other'
  if (
    isColor ||
    lowerKey.startsWith('color.') ||
    lowerKey.includes('color') ||
    lowerKey.includes('primary') ||
    lowerKey.includes('surface') ||
    lowerKey.includes('background')
  ) {
    group = 'color'
  } else if (lowerKey.startsWith('radius.') || lowerKey.includes('radius') || lowerKey.includes('corner')) {
    group = 'radius'
  } else if (
    lowerKey.startsWith('spacing.') ||
    lowerKey.includes('spacing') ||
    lowerKey.includes('padding') ||
    lowerKey.includes('gap')
  ) {
    group = 'spacing'
  }
  return {
    rawKey,
    displayKey,
    value: trimmedValue,
    group,
    isColor,
  }
}

export function cooperFrameStateFromRender(
  render: RenderResponse,
  options: { workerBaseUrl: string; canvasId?: string; fileSha256ByPath?: Record<string, string> },
): CooperFrameState {
  return {
    previewId: render.previewId,
    workerBaseUrl: options.workerBaseUrl,
    ...(options.canvasId ? { canvasId: options.canvasId } : {}),
    themeMode: render.themeMode,
    commitSha: render.commitSha,
    dirtyTree: render.dirtyTree,
    imageWidthPx: render.imageWidthPx,
    imageHeightPx: render.imageHeightPx,
    renderPngBase64: render.renderPngBase64,
    sourceRefs: render.sourceRefs,
    fileSha256ByPath: { ...render.fileSha256ByPath, ...options.fileSha256ByPath },
    overrideBadgeByNodeId: {},
    appliedOverridesByNodeId: {},
    overrideFastPathMsByNodeId: {},
    telemetry: render.telemetry,
  }
}
