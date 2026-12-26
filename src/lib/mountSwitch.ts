/** The browser side of `switch_mount_branch` (RC-619): the same plan, saved through the frame API as one undo step. */
import { create } from 'zustand'
import type { MountedApp } from '../../shared/mountApps'
import { planMountSwitch } from '../../shared/mountSwitch'
import { api } from './api'
import { historyEpoch, recordUpdates, trackSave } from './history'
import { currentPageCanvas } from './pages'
import { useStore } from './store'

/** What the last switch did, for the page's branch control to say. */
interface SwitchReport {
  canvasId: string
  pageId: string | null
  target: MountedApp
  error?: string
  /** the offered screens could not all be added */
  addError?: string
  /** screens the target build does not have; their frames say so */
  missing: string[]
  /** screens only the target build has: offered, never added by the switch */
  added: string[]
}

export const useMountSwitch = create<{ busy: boolean; report: SwitchReport | null }>(() => ({
  busy: false,
  report: null,
}))

async function isPublished(mountUrl: string): Promise<boolean> {
  try {
    return (await fetch(mountUrl, { cache: 'no-store' })).ok
  } catch {
    return false
  }
}

export async function switchMountBranch(target: MountedApp): Promise<void> {
  const canvasId = useStore.getState().canvas?.id
  if (!canvasId || useMountSwitch.getState().busy) return
  const pageId = useStore.getState().activePageId
  const report: SwitchReport = { canvasId, pageId, target, missing: [], added: [] }
  useMountSwitch.setState({ busy: true, report: null })
  try {
    if (!(await isPublished(target.mountUrl))) {
      report.error = `${target.branch} is not built: ${target.app} has no published screens there. Nothing changed.`
      return
    }
    const now = useStore.getState()
    if (now.canvas?.id !== canvasId || now.activePageId !== pageId) return
    const frames = currentPageCanvas()?.frames ?? []
    const plan = planMountSwitch(frames, target)
    const epoch = historyEpoch()
    const save = async () => {
      const done: Parameters<typeof recordUpdates>[0] = []
      for (const { frameId, patch } of plan.changes) {
        const frame = frames.find((f) => f.id === frameId)!
        try {
          const saved = await api.updateFrame(frameId, patch, frame.updatedAt)
          if (useStore.getState().canvas?.id === canvasId) useStore.getState().upsertFrame(saved)
          const before = { html: frame.html, ...(patch.name && { name: frame.name }) }
          done.push({ frameId, before, after: patch })
        } catch {
          /* counted below */
        }
      }
      if (historyEpoch() === epoch) recordUpdates(done)
      if (done.length < plan.changes.length)
        report.error = `Switched ${done.length} of ${plan.changes.length} screens. Choose ${target.branch} again to retry the rest.`
    }
    const saving = save()
    trackSave(saving)
    await saving
    report.missing = plan.missing.map((m) => m.screen)
    report.added = plan.added
  } finally {
    useMountSwitch.setState({ busy: false, report })
  }
}
