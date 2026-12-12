import type { SourceRef } from '../../shared/types'
import type { NonEditableOverrideBadge } from './externalRendererBridge'
import type { OverrideProperty, RenderResponse, TelemetryRecord, ThemeMode } from './externalRendererContract'

export const EXTERNAL_RENDERER_SELECTOR_PREFIX = 'external-renderer:'

export type AndroidUiMode = 'UI_MODE_NIGHT_NO' | 'UI_MODE_NIGHT_YES'

export type ComposeTokenGroup = 'color' | 'spacing' | 'radius' | 'other'

export interface NormalizedComposeToken {
  rawKey: string
  displayKey: string
  value: string
  group: ComposeTokenGroup
  isColor: boolean
}

export interface ExternalRendererFrameState {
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

export function externalRendererSelectorForNode(nodeId: string): string {
  return `${EXTERNAL_RENDERER_SELECTOR_PREFIX}${nodeId}`
}

export function isExternalRendererSelector(selector: string | null | undefined): boolean {
  return typeof selector === 'string' && selector.startsWith(EXTERNAL_RENDERER_SELECTOR_PREFIX)
}

export function parseExternalRendererNodeId(selector: string | null | undefined): string | null {
  if (!isExternalRendererSelector(selector)) return null
  const nodeId = selector!.slice(EXTERNAL_RENDERER_SELECTOR_PREFIX.length)
  return nodeId.length > 0 ? nodeId : null
}

export function sourceRefBasename(file: string): string {
  const parts = file.split(/[\\/]/)
  return parts.at(-1) || file
}

export function formatSourceRef(ref: SourceRef): string {
  return `${sourceRefBasename(ref.file)}:${ref.line} · ${ref.composable}`
}

export const EXTERNAL_RENDERER_DISPLAY_DENSITY = 2.75

/**
 * Compute proportional canvas display dimensions from rendered image pixels and device density,
 * matching LayoutLib Pixel 5 density (2.75x) without clamping height or distorting aspect ratio.
 */
export function externalRendererFrameSize(
  imageWidthPx: number,
  imageHeightPx: number,
  density = EXTERNAL_RENDERER_DISPLAY_DENSITY,
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(imageWidthPx))
  const safeH = Math.max(1, Math.round(imageHeightPx))
  const d = Number.isFinite(density) && density > 0 ? density : EXTERNAL_RENDERER_DISPLAY_DENSITY
  const width = Math.max(80, Math.round(safeW / d))
  const height = Math.max(40, Math.round((width * safeH) / safeW))
  return { width, height }
}

/**
 * Compute the rendered image rectangle inside a container under CSS `object-contain`.
 */
export function externalRendererImageBox(
  imageWidthPx: number,
  imageHeightPx: number,
  containerWidth: number,
  containerHeight: number,
): { x: number; y: number; width: number; height: number } {
  const safeContainerW = Math.max(1, containerWidth)
  const safeContainerH = Math.max(1, containerHeight)
  if (imageWidthPx <= 0 || imageHeightPx <= 0) {
    return { x: 0, y: 0, width: safeContainerW, height: safeContainerH }
  }
  const scale = Math.min(safeContainerW / imageWidthPx, safeContainerH / imageHeightPx)
  const width = imageWidthPx * scale
  const height = imageHeightPx * scale
  return {
    x: (safeContainerW - width) / 2,
    y: (safeContainerH - height) / 2,
    width,
    height,
  }
}

/**
 * Extract PNG pixel dimensions from the IHDR header of a base64 or data-URL PNG string.
 */
export function readPngDimensions(base64OrDataUrl: string): { width: number; height: number } | null {
  try {
    const raw = base64OrDataUrl.includes(',') ? base64OrDataUrl.split(',', 2)[1]! : base64OrDataUrl
    const header = atob(raw.slice(0, 36))
    if (header.length < 24) return null
    if (
      header.charCodeAt(0) !== 0x89 ||
      header.charCodeAt(1) !== 0x50 ||
      header.charCodeAt(2) !== 0x4e ||
      header.charCodeAt(3) !== 0x47
    ) {
      return null
    }
    const width =
      ((header.charCodeAt(16) << 24) |
        (header.charCodeAt(17) << 16) |
        (header.charCodeAt(18) << 8) |
        header.charCodeAt(19)) >>>
      0
    const height =
      ((header.charCodeAt(20) << 24) |
        (header.charCodeAt(21) << 16) |
        (header.charCodeAt(22) << 8) |
        header.charCodeAt(23)) >>>
      0
    if (width <= 0 || height <= 0) return null
    return { width, height }
  } catch {
    return null
  }
}

export function sourceRefDisplayRect(
  ref: SourceRef,
  displayWidth: number,
  displayHeight: number,
): { x: number; y: number; width: number; height: number } {
  const imageBox = externalRendererImageBox(ref.imageWidthPx, ref.imageHeightPx, displayWidth, displayHeight)
  const scaleX = ref.imageWidthPx > 0 ? imageBox.width / ref.imageWidthPx : 1
  const scaleY = ref.imageHeightPx > 0 ? imageBox.height / ref.imageHeightPx : 1
  const x = imageBox.x + ref.boundsPx.left * scaleX
  const y = imageBox.y + ref.boundsPx.top * scaleY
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

export function externalRendererFrameStateFromRender(
  render: RenderResponse,
  options: { workerBaseUrl: string; canvasId?: string; fileSha256ByPath?: Record<string, string> },
): ExternalRendererFrameState {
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
