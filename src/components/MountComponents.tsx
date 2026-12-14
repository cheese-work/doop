import { useState } from 'react'
import { useStore } from '../lib/store'
import { popOutMountComponent } from '../lib/mountComponents'
import {
  closeMountComponent,
  findMountComponent,
  findMountNode,
  mountSelector,
  openMountComponent,
  selectMountComponent,
  type MountComponent,
} from '../lib/neutralMountBridge'
import { Button } from './ui/button'

/** `src/ui/Card.tsx` → `Card.tsx`: the file hint beside a component's name. */
export function sourceFileName(path: string): string {
  const clean = path.split(/[?#]/)[0] ?? path
  return clean.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

function ComponentRow({
  frameId,
  component,
  drilled,
}: {
  frameId: string
  component: MountComponent
  drilled: boolean
}) {
  const [busy, setBusy] = useState(false)
  const hint = sourceFileName(component.sourceFile)
  /* leaving a row clears the highlight, except on the component the Inspector is drilled into */
  const leave = () => selectMountComponent(frameId, drilled ? component.id : null)
  return (
    <li
      data-testid="mount-component-row"
      data-component-id={component.id}
      data-active={drilled || undefined}
      className="group flex items-center gap-1 rounded-control px-1.5 py-1 hover:bg-paper-deep"
      onMouseEnter={() => selectMountComponent(frameId, component.id)}
      onMouseLeave={leave}
    >
      <Button
        data-testid="mount-component-open"
        variant="bare"
        size="inline"
        className="min-w-0 flex-1 justify-start gap-1.5 text-left text-label text-ink hover:bg-transparent"
        title={component.sourceFile ? `${component.name} · ${component.sourceFile}` : component.name}
        onFocus={() => selectMountComponent(frameId, component.id)}
        onBlur={leave}
        onClick={() => openMountComponent(frameId, component.id)}
      >
        <span className="min-w-0 truncate font-medium">{component.name}</span>
        <span
          data-testid="mount-component-count"
          className="flex-none rounded-tag bg-paper-deep px-1.5 py-px font-mono text-micro text-ink-soft"
        >
          ×{component.instanceCount}
        </span>
        {hint && (
          <span data-testid="mount-component-file" className="min-w-0 truncate font-mono text-caption text-ink-faint">
            {hint}
          </span>
        )}
      </Button>
      <Button
        data-testid="mount-component-popout"
        variant="bare"
        size="inline"
        disabled={busy}
        title="Pop out component"
        aria-label={`Pop out component ${component.name}`}
        className="flex-none px-1 text-caption text-ink-faint hover:text-ink"
        onClick={() => {
          setBusy(true)
          void popOutMountComponent(frameId, component.id).finally(() => setBusy(false))
        }}
      >
        Pop out
      </Button>
    </li>
  )
}

/** "Components used (N)": every component the selected mount frame uses, with its instance count and source file. */
export function MountComponentList({ frameId }: { frameId: string }) {
  const components = useStore((s) => s.mountFrames[frameId]?.components)
  const drilledId = useStore((s) => s.mountFrames[frameId]?.componentId ?? null)
  const [open, setOpen] = useState(true)
  if (!components || components.length === 0) return null
  return (
    <section data-testid="mount-components" className="mx-1.5 mb-1 rounded-control border border-line-soft bg-sub">
      <Button
        data-testid="mount-components-toggle"
        variant="bare"
        size="inline"
        aria-expanded={open}
        className="flex w-full items-center justify-between px-2 py-1 text-left text-caption font-medium text-ink-soft hover:text-ink"
        onClick={() => setOpen((v) => !v)}
      >
        <span>Components used ({components.length})</span>
        <span aria-hidden="true" className="font-mono text-micro text-ink-faint">
          {open ? '▾' : '▸'}
        </span>
      </Button>
      {open && (
        <ul data-testid="mount-components-list" className="flex flex-col px-0.5 pb-1">
          {components.map((c) => (
            <ComponentRow key={c.id} frameId={frameId} component={c} drilled={c.id === drilledId} />
          ))}
        </ul>
      )}
    </section>
  )
}

/** The drill-in header: `Frame > Component`, a Back button, a shared-edit note and the component's internal nodes. */
export function MountComponentDrillIn({ frameId }: { frameId: string }) {
  const frameName = useStore((s) => s.canvas?.frames.find((f) => f.id === frameId)?.name ?? 'Frame')
  const component = useStore((s) => {
    const st = s.mountFrames[frameId]
    return st ? findMountComponent(st.components, st.componentId) : null
  })
  const nodes = useStore((s) => s.mountFrames[frameId]?.nodes)
  const selectedId = useStore((s) => s.mountFrames[frameId]?.selectedId ?? null)
  if (!component) return null
  const internals = component.internalNodeIds
    .map((id) => findMountNode(nodes ?? [], id))
    .filter((n): n is NonNullable<typeof n> => n !== null)
  return (
    <div data-testid="mount-component-drillin" className="flex-none border-b border-line-soft px-3 py-2">
      <div className="flex items-center gap-1.5">
        <Button
          data-testid="mount-component-back"
          variant="bare"
          size="inline"
          className="flex-none px-1 text-caption"
          onClick={() => closeMountComponent(frameId)}
        >
          ← Back
        </Button>
        <nav
          aria-label="Breadcrumb"
          data-testid="mount-component-crumb"
          className="min-w-0 flex-1 truncate text-caption"
        >
          <span className="text-ink-faint">{frameName}</span>
          <span aria-hidden="true" className="px-1 text-ink-faint">
            &gt;
          </span>
          <span className="font-medium text-ink">{component.name}</span>
        </nav>
      </div>
      {component.shared && (
        <div data-testid="mount-component-shared-note" role="status" className="mt-1.5 text-caption text-ink-soft">
          Shared edit: changes here update all {component.instanceCount} instances live.
        </div>
      )}
      <ul data-testid="mount-component-nodes" className="mt-1.5 flex flex-col gap-px">
        {internals.map((node) => (
          <li key={node.id}>
            <Button
              variant="bare"
              size="inline"
              data-testid="mount-component-node"
              data-node-id={node.id}
              data-selected={node.id === selectedId || undefined}
              className="w-full justify-start truncate rounded-control px-1.5 py-0.5 text-left text-caption text-ink-soft hover:bg-paper-deep data-[selected]:bg-brand/15 data-[selected]:text-ink"
              onClick={() => useStore.getState().pickElement({ frameId, selector: mountSelector(node.id) }, true)}
            >
              {node.name}
            </Button>
          </li>
        ))}
        {internals.length === 0 && (
          <li className="text-caption text-ink-faint">This component reports no internal nodes.</li>
        )}
      </ul>
    </div>
  )
}
