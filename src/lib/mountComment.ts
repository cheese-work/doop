/**
 * Layer-pinned comments on a Compose mount frame (CHE-12866).
 *
 * A click with the Comment tool resolves the deepest layer of the mount's node tree under the point and
 * pins the comment to it: `mount:<nodeId>` as the selector, and a structured `SourceRef` so `get_comments`
 * hands an agent the exact Kotlin file, line and composable, with no HTML anchor to look up.
 */
import type { SourceRef } from '../../shared/types'
import { mountSelector, type MountBounds, type MountNode } from './neutralMountBridge'

export function scaleMountBounds(bounds: MountBounds, scale: number): MountBounds {
  if (scale === 1) return bounds
  const { x, y, width, height } = bounds
  return { x: x * scale, y: y * scale, width: width * scale, height: height * scale }
}

export function scaleMountNodes(nodes: MountNode[], scale: number): MountNode[] {
  if (scale === 1) return nodes
  return nodes.map((node) => ({
    ...node,
    bounds: scaleMountBounds(node.bounds, scale),
    children: scaleMountNodes(node.children, scale),
  }))
}

/** The deepest node whose box holds the point; a later sibling paints over an earlier one, so it wins. */
export function resolveMountHit(nodes: readonly MountNode[], x: number, y: number): MountNode | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!
    const { x: nx, y: ny, width, height } = node.bounds
    if (x < nx || y < ny || x >= nx + width || y >= ny + height) continue
    return resolveMountHit(node.children, x, y) ?? node
  }
  return null
}

/** `File.kt:12` or `app/src/Screen.kt:12:4` (trailing column ignored) → file and 1-based line. */
export function parseMountSourceLocation(ref: string | undefined): { file: string; line: number } | null {
  const m = /^(.+?):(\d+)(?::\d+)?$/.exec(ref?.trim() ?? '')
  if (!m) return null
  const line = Number(m[2])
  return line >= 1 ? { file: m[1]!.trim(), line } : null
}

/**
 * The node as a `SourceRef`. A mount node has frame-px bounds, so the "image" is the frame and the bounds are
 * clamped into it; null when the node names no `file:line` (nothing an agent could jump to).
 */
export function mountNodeSourceRef(node: MountNode, frameWidth: number, frameHeight: number): SourceRef | null {
  const loc = parseMountSourceLocation(node.sourceRef)
  if (!loc) return null
  const imageWidthPx = Math.max(1, Math.round(frameWidth))
  const imageHeightPx = Math.max(1, Math.round(frameHeight))
  const left = Math.min(Math.max(0, Math.round(node.bounds.x)), imageWidthPx - 1)
  const top = Math.min(Math.max(0, Math.round(node.bounds.y)), imageHeightPx - 1)
  const right = Math.min(imageWidthPx, Math.max(left + 1, Math.round(node.bounds.x + node.bounds.width)))
  const bottom = Math.min(imageHeightPx, Math.max(top + 1, Math.round(node.bounds.y + node.bounds.height)))
  return {
    file: loc.file,
    line: loc.line,
    composable: node.name,
    nodeId: node.id,
    boundsPx: { left, top, right, bottom },
    imageWidthPx,
    imageHeightPx,
    selector: mountSelector(node.id),
  }
}

export interface MountCommentHit {
  selector: string
  tag: string
  text: string
  snippet: string
  rect: { x: number; y: number; width: number; height: number }
  point: { x: number; y: number }
  sizable: false
  sourceRef?: SourceRef
}

/** What a Comment-tool click at `point` pins to, or null when no layer is under it (the frame itself is). */
export function mountCommentHit(
  nodes: readonly MountNode[],
  point: { x: number; y: number },
  frameWidth: number,
  frameHeight: number,
): MountCommentHit | null {
  const node = resolveMountHit(nodes, point.x, point.y)
  if (!node) return null
  const sourceRef = mountNodeSourceRef(node, frameWidth, frameHeight)
  return {
    selector: mountSelector(node.id),
    tag: node.name,
    text: '',
    snippet: node.sourceRef || node.name,
    rect: { ...node.bounds },
    point,
    sizable: false,
    ...(sourceRef ? { sourceRef } : {}),
  }
}
