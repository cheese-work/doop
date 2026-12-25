import { pageMounts } from '../../shared/mountSwitch'
import type { MountedApp } from '../../shared/mountApps'
import { currentPageCanvas } from '../lib/pages'
import { ConfirmDialog } from './ui/alert-dialog'

const branchesOf = (app: string) =>
  pageMounts(currentPageCanvas()?.frames ?? []).find((m) => m.app === app)?.branches ?? []

/** A switch on a page that shows several branches of the app puts them all on one, so it is confirmed first. */
export const mergesBranches = (app: string) => branchesOf(app).length > 1

export function MountMergeConfirm(props: { target: MountedApp; onCancel: () => void; onConfirm: () => void }) {
  const { target, onCancel, onConfirm } = props
  const shown = new Intl.ListFormat('en').format(branchesOf(target.app))
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onCancel()}
      title={`Switch all ${target.app} screens to ${target.branch}?`}
      description={`This page shows ${target.app} on ${shown}. Switching puts all of them on ${target.branch}. Undo restores them only until you reload the page.`}
      confirmLabel={`Switch all to ${target.branch}`}
      onConfirm={onConfirm}
    />
  )
}
