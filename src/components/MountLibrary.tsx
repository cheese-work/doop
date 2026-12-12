import { useStore } from '../lib/store'
import { LIBRARY_DRAG_TYPE, MOUNT_MODIFIERS, insertMountComponent, wireMountWithAgent } from '../lib/mountLibrary'
import {
  addMountStackItem,
  findMountNode,
  mountWiredLabel,
  mountWiredState,
  type MountNode,
} from '../lib/neutralMountBridge'
import { Button } from './ui/button'

/** The amber chip beside an inserted node that no Kotlin source calls yet. */
export function MountWiredBadge({
  node,
  wire,
  testId,
}: {
  node: MountNode
  wire: Record<string, 'requested' | 'wired'>
  testId?: string
}) {
  const state = mountWiredState(node, wire)
  const label = mountWiredLabel(state)
  if (!state || !label) return null
  const wired = state === 'wired'
  return (
    <span
      data-testid={testId ?? (wired ? 'mount-wired-badge' : 'mount-unwired-badge')}
      data-wired-state={state}
      className={
        wired
          ? 'whitespace-nowrap rounded-tag bg-success/15 px-1 py-px text-micro font-medium text-success-ink'
          : 'whitespace-nowrap rounded-tag bg-warning/20 px-1 py-px text-micro font-medium text-warning-ink'
      }
    >
      {label}
    </span>
  )
}

/** The Inspector banner for a preview-only node, with the `Wire with Agent` handoff. */
export function MountUnwiredBanner({ frameId, node }: { frameId: string; node: MountNode }) {
  const wire = useStore((s) => s.mountFrames[frameId]?.wire)
  const state = mountWiredState(node, wire)
  if (state === null) return null
  if (state === 'wired')
    return (
      <div className="flex-none border-b border-line-soft px-3 py-2">
        <MountWiredBadge node={node} wire={wire ?? {}} />
      </div>
    )
  return (
    <div
      data-testid="mount-unwired-banner"
      role="status"
      className="flex-none border-b border-line-soft bg-warning/10 px-3 py-2 text-caption text-ink-soft"
    >
      <div className="mb-1 font-medium text-warning-ink">⚠ Unwired — Preview only</div>
      <div>Component inserted in preview only — state/callbacks are not yet wired into Kotlin source.</div>
      <Button
        data-testid="mount-wire-with-agent"
        variant="bare"
        size="inline"
        disabled={state === 'requested'}
        className="mt-1.5 text-caption font-medium text-brand"
        onClick={() => void wireMountWithAgent(frameId, node.id)}
      >
        {state === 'requested' ? 'Wiring with agent…' : 'Wire with Agent'}
      </Button>
    </div>
  )
}

/** The Library tab: modifiers and the shared composables the mount reports, to drag onto the frame or click in. */
export function MountLibrary({ frameId, nodeId }: { frameId: string; nodeId: string }) {
  const components = useStore((s) => s.mountFrames[frameId]?.components)
  const catalog = useStore((s) => s.mountFrames[frameId]?.stackCatalog)
  const parent = useStore((s) => {
    const st = s.mountFrames[frameId]
    return st ? (findMountNode(st.nodes, nodeId) ?? st.nodes[0] ?? null) : null
  })
  const patch = (dragComponentId: string | null) => useStore.getState().patchMountFrame(frameId, { dragComponentId })
  return (
    <div data-testid="mount-library" className="flex flex-col">
      <section className="border-b border-line-soft px-3 py-2.5">
        <div className="mb-1.5 text-caption font-medium uppercase tracking-wide text-ink-faint">Modifiers</div>
        <ul className="flex flex-wrap gap-1">
          {MOUNT_MODIFIERS.map((name) => {
            const entry = catalog?.items.find((i) => i.id === name || i.name === name)
            return (
              <li key={name}>
                <Button
                  data-testid="mount-library-modifier"
                  variant="bare"
                  size="inline"
                  disabled={!entry || !parent}
                  title={
                    entry
                      ? `Add ${name} to ${parent?.name ?? 'the selection'}`
                      : `${name} is not reported by this mount`
                  }
                  className="rounded-pill bg-paper-deep px-2 py-0.5 font-mono text-caption text-ink-soft disabled:opacity-60"
                  onClick={() => entry && parent && addMountStackItem(frameId, parent.id, entry.id)}
                >
                  {name}
                </Button>
              </li>
            )
          })}
        </ul>
      </section>
      <section className="px-3 py-2.5">
        <div className="mb-1.5 text-caption font-medium uppercase tracking-wide text-ink-faint">Shared composables</div>
        {(!components || components.length === 0) && (
          <div className="text-caption text-ink-faint">This mount reports no shared composables.</div>
        )}
        <ul className="flex flex-col gap-px">
          {components?.map((c) => (
            <li
              key={c.id}
              data-testid="mount-library-component"
              data-component-id={c.id}
              draggable
              className="flex cursor-grab items-center gap-1.5 rounded-control px-1.5 py-1 hover:bg-paper-deep"
              onDragStart={(e) => {
                e.dataTransfer.setData(LIBRARY_DRAG_TYPE, c.id)
                e.dataTransfer.effectAllowed = 'copy'
                patch(c.id)
              }}
              onDragEnd={() => patch(null)}
            >
              <span className="min-w-0 flex-1 truncate text-label font-medium text-ink" title={c.fqn ?? c.name}>
                {c.name}
              </span>
              <Button
                data-testid="mount-library-insert"
                variant="bare"
                size="inline"
                disabled={!parent}
                title={`Insert ${c.name} into ${parent?.name ?? 'the frame'} as a preview`}
                className="flex-none px-1 text-caption text-ink-faint hover:text-ink"
                onClick={() => parent && insertMountComponent(frameId, c.id, parent.id)}
              >
                Insert
              </Button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
