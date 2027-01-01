/** The browser side of `switch_mount_branch` (RC-619): the same plan, saved through the frame API as one undo step. */
import { create } from 'zustand'
import type { MountedApp } from '../../shared/mountApps'
import { mountBranches, planMountSwitch } from '../../shared/mountSwitch'
import { canvasPages } from '../../shared/pages'
import { api } from './api'
import { historyEpoch, type HistoryEntry, recordUpdates, trackSave } from './history'
import { currentPageCanvas } from './pages'
import { useStore, type State } from './store'

/** What the last switch did, for the page's branch control to say. */
interface SwitchReport {
  canvasId: string
  pageId: string | null
  target: MountedApp
  undo?: HistoryEntry
  /** screens only the target build has: offered, never added by the switch */
  added: string[]
}

export const useMountSwitch = create<{ busy: boolean; report: SwitchReport | null }>(() => ({
  busy: false,
  report: null,
}))

useStore.subscribe((state, previous) => {
  if (state.canvas?.id !== previous.canvas?.id) useMountSwitch.setState({ report: null })
})

export function mountSwitchPage({ canvas, activePageId }: Pick<State, 'canvas' | 'activePageId'>) {
  return activePageId ?? (canvas ? canvasPages(canvas)[0]!.id : null)
}

export function mountBranchLabel(branch: string, pullTitle?: string): string {
  const release = /^release[-/](v?\d+\.\d+(?:\.\d+)?(?:[-.][a-z0-9.]+)?)$/i.exec(branch)
  if (release) return `Bản ${release[1]}`
  if (pullTitle?.trim()) return pullTitle.trim()
  const issue = /(?:^|[-/])rc[-/](\d+)(?:$|[-/])/i.exec(branch)
  if (issue) return `RC-${issue[1]}`
  const isHash = /^[a-f\d]{7,}$/i
  if (/^[a-z]{1,12}$/i.test(branch) && !isHash.test(branch)) return branch
  const words = (branch.split('/').at(-1) ?? '')
    .split(/[-_]+/)
    .filter((word) => word && !isHash.test(word))
    .join(' ')
  return /[a-z]{3}/i.test(words) ? words : 'Preview'
}

export function mountMoveLabel(frames: { id: string; name: string; html: string }[], target: MountedApp) {
  const counts = mountBranches(frames, target.app)
  counts.delete(target.branch)
  const count = [...counts.values()].reduce((sum, n) => sum + n, 0)
  return `Move ${count}?`
}

async function isPublished(mountUrl: string): Promise<boolean> {
  try {
    return (await fetch(mountUrl, { cache: 'no-store' })).ok
  } catch {
    return false
  }
}

export async function switchMountBranch(target: MountedApp): Promise<void> {
  const start = useStore.getState()
  const canvasId = start.canvas?.id
  if (!canvasId || useMountSwitch.getState().busy) return
  const pageId = mountSwitchPage(start)
  const epoch = historyEpoch()
  const report: SwitchReport = { canvasId, pageId, target, added: [] }
  let notice: string | undefined
  useMountSwitch.setState({ busy: true, report: null })
  try {
    if (!(await isPublished(target.mountUrl))) {
      notice = `This build isn’t ready. Nothing changed.`
      return
    }
    const now = useStore.getState()
    if (historyEpoch() !== epoch || now.canvas?.id !== canvasId || mountSwitchPage(now) !== pageId) return
    const frames = currentPageCanvas()?.frames ?? []
    const plan = planMountSwitch(frames, target)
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
      if (historyEpoch() === epoch) report.undo = recordUpdates(done)
      if (done.length < plan.changes.length)
        notice = `Switched ${done.length} of ${plan.changes.length} screens. Choose the build again to retry the rest.`
    }
    const saving = save()
    trackSave(saving)
    await saving
    report.added = plan.added
  } finally {
    const now = useStore.getState()
    const stillVisiting = historyEpoch() === epoch && now.canvas?.id === canvasId
    useMountSwitch.setState({ busy: false, report: stillVisiting && report.undo ? report : null })
    if (notice && stillVisiting && mountSwitchPage(now) === pageId) now.pushNotice(notice)
  }
}
