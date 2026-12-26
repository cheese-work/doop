import { useState } from 'react'
import { MOUNT_MODIFIERS, parentOf, useWiring, wireWithAgent } from '../lib/mountLibrary'
import { findMountNode, insertMountComponent } from '../lib/neutralMountBridge'
import { useStore } from '../lib/store'
import { isResidentLimit } from './TeamAllowance'
import { Button } from './ui/button'

/** Library drawer: modifiers, plus the shared composables the mounted runtime reports. Click inserts into the selection. */
export function MountLibrary({ frameId }: { frameId: string }) {
  const st = useStore((s) => s.mountFrames[frameId])
  const [open, setOpen] = useState(true)
  if (!st) return null
  const shared = st.components.filter((c) => c.shared)
  /* an older runtime would ignore the insert: say so instead of offering it */
  const canInsert = st.capabilities.includes('insert')
  const insert = (componentId: string) => {
    const selected = findMountNode(st.nodes, st.selectedId) ?? st.nodes[0] ?? null
    if (!selected) return
    /* a preview takes no children (the runtime refuses it): the next one goes beside it */
    const parent = selected.wiredStatus === 'unwired' ? parentOf(st.nodes, selected.id) : selected
    if (!parent) return
    const index = parent === selected ? parent.children.length : parent.children.indexOf(selected) + 1
    insertMountComponent(frameId, componentId, parent.id, index)
  }
  return (
    <section data-testid="mount-library" className="mx-1.5 mb-1 rounded-control border border-line-soft bg-sub">
      <Button
        variant="bare"
        size="inline"
        aria-expanded={open}
        data-testid="mount-library-toggle"
        className="flex w-full justify-between px-2 py-1 text-left text-caption font-medium text-ink-soft"
        onClick={() => setOpen((v) => !v)}
      >
        <span>Library</span>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
      </Button>
      {open && (
        <div className="px-1 pb-1">
          <div className="px-1 text-micro text-ink-faint">Modifiers</div>
          <ul className="flex flex-wrap gap-1 px-1 pb-1">
            {MOUNT_MODIFIERS.map((m) => (
              <li
                key={m.id}
                data-testid="mount-library-modifier"
                className="rounded-tag bg-paper-deep px-1.5 py-px text-caption"
              >
                {m.label}
              </li>
            ))}
          </ul>
          <div className="px-1 text-micro text-ink-faint">Shared composables</div>
          <ul className="flex flex-col">
            {shared.map((c) => (
              <li key={c.id}>
                <Button
                  variant="bare"
                  size="inline"
                  data-testid="mount-library-component"
                  data-component-id={c.id}
                  disabled={!canInsert}
                  title={`Insert ${c.name} into the selection (preview only)`}
                  className="w-full justify-start px-1.5 py-0.5 text-left text-caption"
                  onClick={() => insert(c.id)}
                >
                  {c.name}
                </Button>
              </li>
            ))}
            {shared.length === 0 && <li className="px-1.5 text-caption text-ink-faint">The page reports none.</li>}
          </ul>
          {!canInsert && shared.length > 0 && (
            <div className="px-1.5 text-caption text-ink-faint">
              This preview cannot insert yet: its mount runtime is older.
            </div>
          )}
        </div>
      )}
    </section>
  )
}

/** Inspector banner for a node inserted in preview only, with the 1-click agent handoff. */
export function MountUnwiredBanner({ frameId, nodeId }: { frameId: string; nodeId: string }) {
  const node = useStore((s) => {
    const m = s.mountFrames[frameId]
    return m ? findMountNode(m.nodes, nodeId) : null
  })
  const { request, status } = useWiring(frameId, nodeId)
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<{ nodeId: string; text: string } | null>(null)
  if (!node || (node.wiredStatus === undefined && status !== 'wired')) return null
  if (status === 'wired' || node.wiredStatus === 'wired')
    return (
      <div data-testid="mount-wired-badge" role="status" className="px-3 py-2 text-caption text-success-ink">
        ✓ Wired
      </div>
    )
  const send = async () => {
    setSending(true)
    setProblem(null)
    try {
      const refusal = await wireWithAgent(frameId, nodeId)
      if (refusal) setProblem({ nodeId, text: refusal })
    } catch (err) {
      if (isResidentLimit(err)) useStore.getState().setLimitWall(true)
      else console.error(err)
      setProblem({ nodeId, text: 'That request did not go through. Try again.' })
    } finally {
      setSending(false)
    }
  }
  const note =
    problem?.nodeId === nodeId ? problem.text : status === 'failed' ? 'The last request did not complete.' : null
  return (
    <div data-testid="mount-unwired-banner" role="status" className="border-b border-line-soft bg-warning/15 px-3 py-2">
      <div className="text-caption font-medium text-warning-ink">⚠ Unwired — Preview only</div>
      <div className="text-caption text-ink-soft">
        Component inserted in preview only — state/callbacks are not yet wired into Kotlin source.
      </div>
      {request && status === 'sent' ? (
        <div className="mt-1 text-caption text-ink-soft">
          Sent to {request.agent}. Shows Wired once that comment thread is resolved.
        </div>
      ) : (
        <Button
          data-testid="mount-wire-with-agent"
          size="inline"
          className="mt-1"
          disabled={sending}
          onClick={() => void send()}
        >
          Wire with Agent
        </Button>
      )}
      {note && <div className="mt-1 text-caption text-warning-ink">{note}</div>}
    </div>
  )
}
