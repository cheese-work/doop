import { useStore } from '../lib/store'
import { useEffect, useRef } from 'react'
import { mountDraftKey, mountSourceKey, useMountDrafts } from '../lib/mountDrafts'
import {
  applyMountSource,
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
import { Button } from './ui/button'
import { Textarea } from './ui/textarea'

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

const CODE_LINE_HEIGHT = 16
const CODE_PAD = 6

/** The mounted file, with the selected node's line marked. Edits stay as a draft until the mount confirms them. */
export function MountSourceEditor({ frameId }: { frameId: string }) {
  const source = useStore((s) => s.mountFrames[frameId]?.source ?? null)
  const status = useStore((s) => s.mountFrames[frameId]?.sourceStatus ?? 'idle')
  const message = useStore((s) => s.mountFrames[frameId]?.sourceMessage ?? null)
  const draft = useMountDrafts((s) => (source ? s.sources[mountSourceKey(frameId, source.filePath)] : undefined))
  const area = useRef<HTMLTextAreaElement>(null)
  const line = source?.highlightLine ?? null
  useEffect(() => {
    if (line && area.current) area.current.scrollTop = Math.max(0, (line - 3) * CODE_LINE_HEIGHT)
  }, [line, source?.filePath])
  if (!source) return null
  const shown = draft ?? source.content
  const dirty = draft !== undefined && draft !== source.content
  return (
    <div data-testid="mount-source" className="border-b border-line-soft px-3 py-2.5">
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="text-caption font-medium uppercase tracking-wide text-ink-faint">Code</span>
        <span
          data-testid="mount-source-path"
          className="min-w-0 flex-1 truncate text-right font-mono text-caption text-ink-faint"
          title={source.filePath}
        >
          {source.filePath}
          {line ? `:${line}` : ''}
        </span>
      </div>
      <div className="relative overflow-hidden rounded-control border border-line-soft bg-sub">
        {line && (
          <div
            data-testid="mount-source-highlight"
            data-line={line}
            className="pointer-events-none absolute inset-x-0 bg-brand/15"
            style={{ top: CODE_PAD + (line - 1) * CODE_LINE_HEIGHT, height: CODE_LINE_HEIGHT }}
          />
        )}
        <Textarea
          variant="bare"
          ref={area}
          data-testid="mount-source-editor"
          data-language={source.language}
          spellCheck={false}
          wrap="off"
          readOnly={source.readOnly}
          value={shown}
          onChange={(e) => useMountDrafts.getState().setSourceDraft(frameId, source.filePath, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') useMountDrafts.getState().clearSourceDraft(frameId, source.filePath)
          }}
          onScroll={(e) => {
            const bar = e.currentTarget.previousElementSibling as HTMLElement | null
            if (bar && line) bar.style.top = `${CODE_PAD + (line - 1) * CODE_LINE_HEIGHT - e.currentTarget.scrollTop}px`
          }}
          className="relative block h-40 resize-y font-mono text-caption"
          style={{ lineHeight: `${CODE_LINE_HEIGHT}px`, padding: `${CODE_PAD}px 8px`, whiteSpace: 'pre', tabSize: 2 }}
        />
      </div>
      <div className="mt-1.5 flex items-center gap-1.5">
        <Button
          data-testid="mount-source-apply"
          variant="brand"
          size="pill"
          disabled={source.readOnly || !dirty || status === 'applying'}
          onClick={() => applyMountSource(frameId, shown)}
        >
          Apply
        </Button>
        <span
          data-testid="mount-source-status"
          data-status={status}
          role="status"
          className={status === 'error' ? 'text-caption text-accent-ink' : 'text-caption text-ink-faint'}
        >
          {source.readOnly
            ? 'Read-only'
            : status === 'applying'
              ? 'Applying…'
              : status === 'error'
                ? (message ?? 'Could not apply')
                : status === 'applied' && !dirty
                  ? 'Applied'
                  : dirty
                    ? 'Unsent edits'
                    : ''}
        </span>
      </div>
    </div>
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
      <MountSourceEditor frameId={frameId} />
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
