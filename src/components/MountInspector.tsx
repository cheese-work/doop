import { useStore } from '../lib/store'
import { mountDraftKey, useMountDrafts } from '../lib/mountDrafts'
import {
  findMountNode,
  groupMountProps,
  mountEditRefusal,
  setMountProp,
  type MountNode,
  type MountProp,
  type MountRefusal,
} from '../lib/neutralMountBridge'
import { LayerKindIcon } from './LayerKindIcon'
import { PanelBody, PanelClose, PanelHeader } from './ui/panel'
import { Input } from './ui/input'
import { SelectField } from './ui/property-field'

const HEX = /^#[0-9a-f]{6}$/i
const field = 'min-w-0 flex-1'

function RefusalBadge({ ownership, usedInCount, reason }: { ownership: string; usedInCount: number; reason: string }) {
  return (
    <div
      data-testid="mount-refusal-badge"
      data-ownership={ownership}
      role="status"
      className="mx-3 mt-2.5 rounded-control border border-accent-ink/30 bg-accent-ink/10 p-2 text-caption break-words text-accent-ink"
    >
      <div className="font-medium">
        Not editable here · {ownership}
        <span data-testid="mount-refusal-used-in"> · Used in {usedInCount} places</span>
      </div>
      <div className="mt-0.5 text-ink-soft">{reason}</div>
    </div>
  )
}

function PropControl({
  id,
  prop,
  disabled,
  draft,
  onDraft,
  onCommit,
}: {
  id: string
  prop: MountProp
  disabled: boolean
  draft: string | undefined
  onDraft: (value: string | undefined) => void
  onCommit: (value: string | number) => void
}) {
  const shown = draft ?? String(prop.value)
  /* Esc is the explicit discard: the field goes back to the mount's value */
  const discardOnEscape = (e: { key: string }) => {
    if (e.key === 'Escape') onDraft(undefined)
  }
  const testid = `mount-prop-${id}`
  if (prop.kind === 'select') {
    const options = (prop.options ?? [String(prop.value)]).map((o) => ({ value: o, label: o }))
    return (
      <span data-testid={testid} className="min-w-0 flex-1">
        <SelectField
          label={prop.label}
          disabled={disabled}
          value={shown}
          options={options}
          onChange={(v) => {
            onDraft(v)
            onCommit(v)
          }}
        />
      </span>
    )
  }
  if (prop.kind === 'color') {
    const asHex = HEX.test(shown) ? shown : '#000000'
    return (
      <>
        <Input
          variant="bare"
          inputSize="auto"
          type="color"
          data-testid={`${testid}-picker`}
          disabled={disabled}
          value={asHex}
          className="size-6 flex-none cursor-pointer rounded-control border border-line-soft"
          onChange={(e) => {
            onDraft(e.target.value)
            onCommit(e.target.value)
          }}
        />
        <Input
          variant="field"
          inputSize="auto"
          data-testid={testid}
          className={field}
          disabled={disabled}
          value={shown}
          spellCheck={false}
          onChange={(e) => {
            onDraft(e.target.value)
            if (HEX.test(e.target.value)) onCommit(e.target.value)
          }}
          onKeyDown={discardOnEscape}
        />
      </>
    )
  }
  if (prop.kind === 'number') {
    const n = Number(shown)
    const commit = (raw: string) => {
      onDraft(raw)
      if (raw.trim() !== '' && Number.isFinite(Number(raw))) onCommit(Number(raw))
    }
    return (
      <>
        {prop.min !== undefined && prop.max !== undefined && (
          <Input
            variant="field"
            inputSize="auto"
            type="range"
            data-testid={`${testid}-slider`}
            disabled={disabled}
            min={prop.min}
            max={prop.max}
            value={Number.isFinite(n) ? n : prop.min}
            className="min-w-0 flex-1"
            onChange={(e) => commit(e.target.value)}
          />
        )}
        <Input
          variant="field"
          inputSize="auto"
          type="number"
          data-testid={testid}
          className={field + ' max-w-[64px] flex-none'}
          disabled={disabled}
          min={prop.min}
          max={prop.max}
          value={shown}
          onChange={(e) => commit(e.target.value)}
          onKeyDown={discardOnEscape}
        />
        {prop.unit && <span className="w-5 flex-none text-caption text-ink-faint">{prop.unit}</span>}
      </>
    )
  }
  return (
    <Input
      variant="field"
      inputSize="auto"
      data-testid={testid}
      className={field}
      disabled={disabled}
      value={shown}
      onChange={(e) => {
        onDraft(e.target.value)
        onCommit(e.target.value)
      }}
      onKeyDown={discardOnEscape}
    />
  )
}

function Body({ frameId, node, refusal }: { frameId: string; node: MountNode; refusal: MountRefusal | null }) {
  /* what the user typed and the mount has not confirmed stays on screen, so a refused edit is never lost */
  const drafts = useMountDrafts((s) => s.drafts)
  const sections = groupMountProps(node)
  const shownRefusal =
    refusal && refusal.nodeId === node.id
      ? refusal
      : node.ownership !== 'LOCAL'
        ? {
            nodeId: node.id,
            key: '',
            ownership: node.ownership,
            usedInCount: node.usedInCount,
            reason: `This ${node.ownership} node is shared: an edit would change ${node.usedInCount} places.`,
          }
        : null
  return (
    <>
      {shownRefusal && (
        <RefusalBadge
          ownership={shownRefusal.ownership}
          usedInCount={shownRefusal.usedInCount}
          reason={shownRefusal.reason}
        />
      )}
      {sections.length === 0 && (
        <div className="px-3 py-3 text-caption text-ink-soft">This node reports no properties.</div>
      )}
      {sections.map((section) => (
        <div
          key={section.id}
          data-testid={`mount-section-${section.id}`}
          className="border-b border-line-soft px-3 py-2.5"
        >
          <div className="mb-1.5 text-caption font-medium uppercase tracking-wide text-ink-faint">{section.label}</div>
          {section.keys.map((key) => {
            const prop = node.props[key]!
            const blocked = !!mountEditRefusal(node, key)
            return (
              <label key={key} className="mb-1.5 flex items-center gap-1.5">
                <span className="w-[78px] flex-none truncate text-caption text-ink-soft" title={prop.label}>
                  {prop.label}
                </span>
                <PropControl
                  id={key}
                  prop={prop}
                  disabled={blocked}
                  draft={drafts[mountDraftKey(frameId, node.id, key)]}
                  onDraft={(v) => {
                    const { setDraft, clearDraft } = useMountDrafts.getState()
                    if (v === undefined) clearDraft(frameId, node.id, key)
                    else setDraft(frameId, node.id, key, v)
                  }}
                  onCommit={(value) => setMountProp(frameId, node.id, key, value)}
                />
              </label>
            )
          })}
        </div>
      ))}
    </>
  )
}

/** The Inspector for a selected node of a neutral extension mount: its props in four sections, edited live. */
export function MountInspector({ frameId, nodeId, onClose }: { frameId: string; nodeId: string; onClose: () => void }) {
  const node = useStore((s) => {
    const st = s.mountFrames[frameId]
    return st ? findMountNode(st.nodes, nodeId) : null
  })
  const refusal = useStore((s) => s.mountFrames[frameId]?.refusal ?? null)
  return (
    <div data-testid="mount-inspector" className="flex min-h-0 flex-1 flex-col">
      <PanelHeader className="pl-3">
        <span className="text-label font-medium text-ink">Inspector</span>
        <PanelClose onClick={onClose} />
      </PanelHeader>
      <div className="flex flex-none items-center gap-[7px] border-b border-line-soft px-3 py-2.5">
        <span className="grid size-5 flex-none place-items-center text-ink-faint">
          <LayerKindIcon kind="box" />
        </span>
        <div className="min-w-0 flex-1">
          <div data-testid="mount-inspector-name" className="truncate text-label font-medium text-ink">
            {node?.name ?? nodeId}
          </div>
          {node && <div className="truncate font-mono text-caption text-ink-faint">{node.kind}</div>}
        </div>
      </div>
      <PanelBody>
        {node ? (
          /* drafts live in the draft store by frame, node and prop, so changing selection keeps them */
          <Body key={node.id} frameId={frameId} node={node} refusal={refusal} />
        ) : (
          <div className="px-3 py-3 text-caption text-ink-soft">This node is no longer in the mounted page.</div>
        )}
      </PanelBody>
    </div>
  )
}
