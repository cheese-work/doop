/* RC-607: what a sleeping tab must not throw away. Kept apart from tabSleep.ts, which `ws.ts` imports and so must
   not import anything that leads back to it. */
import { isFrameExporting } from './frameExport'
import { wokenMounts } from './mountWake'
import { hasUnconfirmedStackEdit, type MountNode } from './neutralMountBridge'
import { useStore } from './store'

const hasStackSteps = (nodes: readonly MountNode[]): boolean =>
  nodes.some((node) => !!node.stackUndo || hasStackSteps(node.children ?? []))

/** True while the frame's live page holds something a new page would not have: it then stays alive through sleep. */
export function mountPageHoldsWork(frameId: string): boolean {
  if (isFrameExporting(frameId) || wokenMounts().has(frameId) || hasUnconfirmedStackEdit(frameId)) return true
  const mount = useStore.getState().mountFrames[frameId]
  if (!mount) return false
  return (
    mount.liveEdited ||
    mount.sourceLive !== null ||
    mount.sourceStatus === 'applying' ||
    mount.inlineEdit !== null ||
    hasStackSteps(mount.nodes)
  )
}
