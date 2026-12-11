import { useStore } from '../lib/store'
import { useEffect, useRef, useState } from 'react'
import { mountDraftKey, mountSourceKey, useMountDrafts } from '../lib/mountDrafts'
import {
  applyMountSource,
  findMountNode,
  groupMountProps,
  isOwnershipRefusal,
  mountEditRefusal,
  addMountStackItem,
  removeMountStackItem,
  reorderMountStack,
  resetMountProp,
  sendToMount,
  setMountProp,
  toggleMountStackItem,
  type MountNode,
  type MountProp,
  type MountPropLayer,
  type MountPropOrigin,
  type MountRefusal,
  type MountStackCatalog,
} from '../lib/neutralMountBridge'
import { LayerKindIcon } from './LayerKindIcon'
import { PanelBody, PanelClose, PanelHeader, PanelTab, PanelTabPanel, PanelTabs, PanelTabsRoot } from './ui/panel'
import { Input } from './ui/input'
import { NumberField, SelectField } from './ui/property-field'
import { Button } from './ui/button'
import { Textarea } from './ui/textarea'
import { ArrowDownIcon, ArrowUpIcon, EyeClosedIcon, EyeIcon, PlusIcon, XIcon } from './ui/icons'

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

const ORIGIN_LABEL: Record<MountPropOrigin, string> = {
  INLINE_LITERAL: 'Local',
  THEME_TOKEN: 'Token',
  INHERITED: 'Inherited',
  COMPONENT_DEFAULT: 'Default',
  LIVE_OVERRIDE: 'Edited',
  COMPUTED: 'Computed',
}

function LayerRow({ layer }: { layer: MountPropLayer }) {
  return (
    <li
      data-testid="mount-trace-layer"
      data-active={layer.active}
      data-origin={layer.origin}
      className={layer.active ? 'text-ink' : 'text-ink-faint'}
    >
      <div className={layer.active ? 'font-medium' : 'line-through'}>
        {layer.label} · <span className="font-mono">{String(layer.value)}</span>
      </div>
      {(layer.sourceRef || layer.expression) && (
        <div className="truncate font-mono" title={[layer.sourceRef, layer.expression].filter(Boolean).join(' ')}>
          {[layer.sourceRef, layer.expression].filter(Boolean).join(' · ')}
        </div>
      )}
      {!layer.active && layer.reason && (
        <div data-testid="mount-trace-reason" className="text-ink-soft">
          Overridden: {layer.reason}
        </div>
      )}
    </li>
  )
}

/** Where a prop's winning value comes from and every value it shadows, with a reset while a live override is active. */
function ProvenanceTrace({ prop, id, onReset }: { prop: MountProp; id: string; onReset: () => void }) {
  const p = prop.provenance!
  return (
    <div
      data-testid={`mount-prop-trace-${id}`}
      className="mb-1.5 ml-[84px] rounded-control border border-line-soft bg-sub p-2 text-caption"
    >
      <div className="text-ink-soft">{p.summary}</div>
      {(p.sourceRef || p.expression) && (
        <div className="mt-0.5 break-all font-mono text-ink-faint">
          {[p.sourceRef, p.expression].filter(Boolean).join(' · ')}
        </div>
      )}
      {p.chain.length > 0 && (
        <ul className="mt-1.5 flex flex-col gap-1.5">
          {p.chain.map((layer, i) => (
            <LayerRow key={i} layer={layer} />
          ))}
        </ul>
      )}
      {p.origin === 'LIVE_OVERRIDE' && (
        <Button
          data-testid={`mount-prop-reset-${id}`}
          variant="bare"
          size="inline"
          className="mt-1.5 text-accent-ink"
          onClick={onReset}
        >
          Reset
        </Button>
      )}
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
    const low = prop.min ?? -1e9
    /* the slider spans sliderMin..sliderMax (or min..64); a typed value is only bounded by what the mount accepts */
    const span: readonly [number, number] | undefined =
      prop.sliderMin !== undefined || prop.sliderMax !== undefined || prop.min !== undefined
        ? [prop.sliderMin ?? prop.min ?? 0, prop.sliderMax ?? 64]
        : undefined
    return (
      <NumberField
        className="min-w-0 flex-1"
        label={prop.label}
        testId={testid}
        disabled={disabled}
        value={Number.isFinite(n) ? n : null}
        unit={prop.unit ?? ''}
        min={low}
        slider={span}
        onCommit={(v) => {
          onDraft(String(v))
          onCommit(v)
        }}
      />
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

/** The mounted file, with synced line numbers, active line highlight, and collapsible applied diff preview. */
export function MountSourceEditor({ frameId }: { frameId: string }) {
  const source = useStore((s) => s.mountFrames[frameId]?.source ?? null)
  const selectedId = useStore((s) => s.mountFrames[frameId]?.selectedId ?? null)
  const status = useStore((s) => s.mountFrames[frameId]?.sourceStatus ?? 'idle')
  const message = useStore((s) => s.mountFrames[frameId]?.sourceMessage ?? null)
  const diff = useStore((s) => s.mountFrames[frameId]?.sourceDiff ?? null)
  const draft = useMountDrafts((s) => (source ? s.sources[mountSourceKey(frameId, source.filePath)] : undefined))
  const area = useRef<HTMLTextAreaElement>(null)
  const gutterInner = useRef<HTMLDivElement>(null)
  const highlightTrack = useRef<HTMLDivElement>(null)
  const line = source?.highlightLine ?? null
  const anchorKey = `${source?.filePath ?? ''}:${line ?? ''}`
  const [cursor, setCursor] = useState<{ key: string; line: number } | null>(null)
  const [collapsedDiff, setCollapsedDiff] = useState<string | null>(null)
  const cursorLine = cursor?.key === anchorKey ? cursor.line : null
  const diffOpen = diff !== null && collapsedDiff !== diff

  useEffect(() => {
    if (!source) sendToMount(frameId, { type: 'host:requestSource', ...(selectedId ? { nodeId: selectedId } : {}) })
  }, [frameId, selectedId, source])

  useEffect(() => {
    if (line && area.current) {
      const nextTop = Math.max(0, (line - 3) * CODE_LINE_HEIGHT)
      area.current.scrollTop = nextTop
      const shift = `translateY(${-nextTop}px)`
      if (gutterInner.current) gutterInner.current.style.transform = shift
      if (highlightTrack.current) highlightTrack.current.style.transform = shift
    }
  }, [line, source?.filePath])

  if (!source) {
    return (
      <div data-testid="mount-source-empty" className="px-3 py-3 text-caption text-ink-soft">
        No source file reported for this selection.
      </div>
    )
  }

  const shown = draft ?? source.content
  const dirty = draft !== undefined && draft !== source.content
  const lineCount = Math.max(1, shown.split('\n').length)
  const rawActive = cursorLine ?? line
  const activeLine = rawActive !== null ? Math.min(Math.max(1, rawActive), lineCount) : null

  const syncCursor = (el: HTMLTextAreaElement) => {
    const pos = typeof el.selectionStart === 'number' ? el.selectionStart : 0
    setCursor({ key: anchorKey, line: el.value.slice(0, pos).split('\n').length })
  }

  return (
    <div data-testid="mount-source" className="px-3 py-2.5">
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="text-caption font-medium uppercase tracking-wide text-ink-faint">Source</span>
        <span
          data-testid="mount-source-path"
          className="min-w-0 flex-1 truncate text-right font-mono text-caption text-ink-faint"
          title={source.filePath}
        >
          {source.filePath}
          {activeLine ? `:${activeLine}` : ''}
        </span>
      </div>
      <div className="relative flex h-52 overflow-hidden rounded-control border border-line-soft bg-sub">
        <div
          data-testid="mount-source-gutter"
          aria-hidden="true"
          className="flex-none select-none overflow-hidden border-r border-line-soft bg-paper-deep/50 text-right font-mono text-caption text-ink-faint"
        >
          <div
            ref={gutterInner}
            style={{
              padding: `${CODE_PAD}px 6px`,
              lineHeight: `${CODE_LINE_HEIGHT}px`,
            }}
          >
            {Array.from({ length: lineCount }, (_, idx) => {
              const num = idx + 1
              const active = activeLine === num
              return (
                <div
                  key={num}
                  data-testid="mount-source-line-number"
                  data-line={num}
                  data-active={active || undefined}
                  className={active ? 'font-medium text-brand' : undefined}
                >
                  {num}
                </div>
              )
            })}
          </div>
        </div>
        <div className="relative min-w-0 flex-1 overflow-hidden">
          <div ref={highlightTrack} className="pointer-events-none absolute inset-x-0 top-0">
            {activeLine && (
              <div
                data-testid="mount-source-highlight"
                data-line={activeLine}
                className="pointer-events-none absolute inset-x-0 bg-brand/15"
                style={{ top: CODE_PAD + (activeLine - 1) * CODE_LINE_HEIGHT, height: CODE_LINE_HEIGHT }}
              />
            )}
          </div>
          <Textarea
            variant="bare"
            ref={area}
            data-testid="mount-source-editor"
            data-language={source.language}
            spellCheck={false}
            wrap="off"
            readOnly={source.readOnly}
            value={shown}
            onChange={(e) => {
              useMountDrafts.getState().setSourceDraft(frameId, source.filePath, e.target.value)
              syncCursor(e.currentTarget)
            }}
            onClick={(e) => syncCursor(e.currentTarget)}
            onKeyUp={(e) => syncCursor(e.currentTarget)}
            onSelect={(e) => syncCursor(e.currentTarget)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') useMountDrafts.getState().clearSourceDraft(frameId, source.filePath)
            }}
            onScroll={(e) => {
              const shift = `translateY(${-e.currentTarget.scrollTop}px)`
              if (gutterInner.current) gutterInner.current.style.transform = shift
              if (highlightTrack.current) highlightTrack.current.style.transform = shift
            }}
            className="relative block h-full w-full resize-none font-mono text-caption"
            style={{ lineHeight: `${CODE_LINE_HEIGHT}px`, padding: `${CODE_PAD}px 8px`, whiteSpace: 'pre', tabSize: 2 }}
          />
        </div>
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
      {diff && (
        <div className="mt-2 rounded-control border border-line-soft bg-sub">
          <Button
            variant="bare"
            size="inline"
            data-testid="mount-source-diff-toggle"
            aria-expanded={diffOpen}
            onClick={() => setCollapsedDiff((prev) => (prev === diff ? null : diff))}
            className="flex w-full items-center justify-between px-2 py-1 text-left text-caption font-medium text-ink-soft hover:text-ink"
          >
            <span>Diff</span>
            <span aria-hidden="true" className="font-mono text-micro text-ink-faint">
              {diffOpen ? '▾' : '▸'}
            </span>
          </Button>
          {diffOpen && (
            <pre
              data-testid="mount-source-diff"
              className="max-h-40 overflow-auto border-t border-line-soft px-2 py-1.5 font-mono text-micro leading-relaxed"
            >
              {diff.split('\n').map((row, idx) => (
                <div
                  key={idx}
                  className={
                    row.startsWith('+') && !row.startsWith('+++')
                      ? 'text-brand'
                      : row.startsWith('-') && !row.startsWith('---')
                        ? 'text-accent-ink'
                        : 'text-ink-faint'
                  }
                >
                  {row || ' '}
                </div>
              ))}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}

function StackSection({
  frameId,
  node,
  catalog,
}: {
  frameId: string
  node: MountNode
  catalog: MountStackCatalog | null
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const picker = useRef<HTMLDivElement>(null)
  const items = node.stack ?? []
  const catalogItems = catalog?.items ?? []
  const filtered = catalogItems.filter((item) =>
    `${item.name} ${item.summary ?? ''} ${item.sourceRef ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const ordered = (from: number, to: number) => {
    const next = [...items]
    const [item] = next.splice(from, 1)
    if (!item) return
    next.splice(to, 0, item)
    reorderMountStack(
      frameId,
      node.id,
      next.map((entry) => entry.id),
    )
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!picker.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  return (
    <section
      data-testid="mount-stack-section"
      className="relative border-b border-line-soft px-3 py-2.5"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="mb-1.5 flex items-center">
        <div className="flex-1 text-caption font-medium uppercase tracking-wide text-ink-faint">
          {catalog?.label || 'Stack'}
        </div>
        {catalogItems.length > 0 && (
          <Button
            data-testid="mount-stack-add"
            variant="bare"
            size="inline"
            aria-expanded={open}
            aria-label={`Add ${catalog?.label || 'stack item'}`}
            onClick={() => {
              setQuery('')
              setOpen((value) => !value)
            }}
            className="gap-1 text-caption"
          >
            <PlusIcon size={12} /> Add
          </Button>
        )}
      </div>
      <div className="flex flex-col gap-1">
        {items.map((item, index) => (
          <div
            key={item.id}
            data-testid={`mount-stack-item-${item.id}`}
            draggable={items.length > 1}
            onDragStart={(event) => {
              setDraggedId(item.id)
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', item.id)
            }}
            onDragEnd={() => setDraggedId(null)}
            onDragOver={(event) => {
              if (draggedId && draggedId !== item.id) event.preventDefault()
            }}
            onDrop={(event) => {
              event.preventDefault()
              const sourceId = draggedId || event.dataTransfer.getData('text/plain')
              const from = items.findIndex((candidate) => candidate.id === sourceId)
              if (from >= 0 && from !== index) ordered(from, index)
              setDraggedId(null)
            }}
            className={`flex min-w-0 items-center gap-1 rounded-control border border-line-soft bg-sub px-1.5 py-1 ${draggedId === item.id ? 'opacity-50' : ''}`}
          >
            <span aria-hidden="true" className="cursor-grab select-none px-1 text-ink-faint">
              ⠿
            </span>
            <span
              data-testid={`mount-stack-chip-${item.id}`}
              className={`min-w-0 flex-1 truncate text-caption ${item.enabled ? 'text-ink' : 'text-ink-faint line-through'}`}
              title={item.sourceRef ?? undefined}
            >
              {item.name}
              {Object.values(item.args).length ? `(${Object.values(item.args).join(', ')})` : ''}
            </span>
            {item.category === 'custom' && (
              <span
                data-testid={`mount-stack-custom-${item.id}`}
                title={item.sourceRef ? `Source: ${item.sourceRef}` : 'Project item'}
                className="flex-none rounded-tag bg-brand/10 px-1 py-0.5 text-micro leading-none text-brand"
              >
                Custom
              </span>
            )}
            <Button
              data-testid={`mount-stack-move-up-${item.id}`}
              variant="bare"
              size="icon-sm"
              aria-label={`Move ${item.name} up`}
              title="Move up"
              disabled={index === 0}
              onClick={() => ordered(index, index - 1)}
            >
              <ArrowUpIcon size={12} />
            </Button>
            <Button
              data-testid={`mount-stack-move-down-${item.id}`}
              variant="bare"
              size="icon-sm"
              aria-label={`Move ${item.name} down`}
              title="Move down"
              disabled={index === items.length - 1}
              onClick={() => ordered(index, index + 1)}
            >
              <ArrowDownIcon size={12} />
            </Button>
            <Button
              data-testid={`mount-stack-toggle-${item.id}`}
              variant="bare"
              size="icon-sm"
              aria-label={`${item.enabled ? 'Disable' : 'Enable'} ${item.name}`}
              aria-pressed={item.enabled}
              title={item.enabled ? 'Disable' : 'Enable'}
              disabled={!item.editable}
              onClick={() => toggleMountStackItem(frameId, node.id, item.id, !item.enabled)}
            >
              {item.enabled ? <EyeIcon size={12} /> : <EyeClosedIcon size={12} />}
            </Button>
            <Button
              data-testid={`mount-stack-remove-${item.id}`}
              variant="bare"
              size="icon-sm"
              aria-label={`Remove ${item.name}`}
              title="Remove"
              disabled={!item.editable}
              onClick={() => removeMountStackItem(frameId, node.id, item.id)}
            >
              <XIcon size={12} />
            </Button>
          </div>
        ))}
        {items.length === 0 && <div className="py-1 text-caption text-ink-faint">No items</div>}
      </div>
      {open && (
        <div
          ref={picker}
          data-testid="mount-stack-picker"
          className="absolute left-3 right-3 top-full z-20 mt-1 rounded-control border border-line bg-surface p-2 shadow-elevation-2"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <Input
            data-testid="mount-stack-search"
            aria-label={`Search ${catalog?.label || 'stack catalog'}`}
            placeholder="Search catalog"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-8 rounded-control border border-line-soft bg-sub px-2 text-caption"
            autoFocus
          />
          <div className="mt-2 max-h-52 overflow-auto">
            {(['custom', 'standard'] as const).map((category) => {
              const group = filtered.filter((item) => item.category === category)
              if (!group.length) return null
              return (
                <div key={category}>
                  <div className="px-1 py-1 text-micro font-medium uppercase tracking-wide text-ink-faint">
                    {category === 'custom' ? 'Custom (Project)' : 'Standard'}
                  </div>
                  {group.map((item) => (
                    <Button
                      key={item.id}
                      variant="bare"
                      size="inline"
                      block
                      data-testid={`mount-stack-picker-item-${item.id}`}
                      title={item.summary ?? item.sourceRef}
                      className="justify-start rounded-row px-2 py-1.5 text-left text-caption text-ink"
                      onClick={() => {
                        addMountStackItem(frameId, node.id, item.id)
                        setOpen(false)
                      }}
                    >
                      <span className="min-w-0 flex-1 truncate">{item.name}</span>
                      {item.sourceRef && (
                        <span className="ml-2 max-w-28 truncate font-mono text-micro text-ink-faint">
                          {item.sourceRef}
                        </span>
                      )}
                    </Button>
                  ))}
                </div>
              )
            })}
            {filtered.length === 0 && <div className="px-2 py-2 text-caption text-ink-faint">No matches</div>}
          </div>
        </div>
      )}
    </section>
  )
}

function Body({
  frameId,
  node,
  refusal,
  stackCatalog,
}: {
  frameId: string
  node: MountNode
  refusal: MountRefusal | null
  stackCatalog: MountStackCatalog | null
}) {
  /* what the user typed and the mount has not confirmed stays on screen, so a refused edit is never lost */
  const drafts = useMountDrafts((s) => s.drafts)
  const [traceOpen, setTraceOpen] = useState<Record<string, boolean>>({})
  const sections = groupMountProps(node)
  const shownRefusal =
    refusal && refusal.nodeId === node.id && isOwnershipRefusal(refusal)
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
      {(node.stack !== undefined || stackCatalog !== null) && (
        <StackSection frameId={frameId} node={node} catalog={stackCatalog} />
      )}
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
            const open = !!traceOpen[key]
            const refused = refusal && refusal.nodeId === node.id && refusal.key === key && !isOwnershipRefusal(refusal)
            return (
              <div key={key}>
                <div className="mb-1.5 flex items-center gap-1.5">
                  <label className="flex min-w-0 flex-1 items-center gap-1.5">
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
                  {prop.provenance && (
                    <Button
                      data-testid={`mount-prop-origin-${key}`}
                      data-origin={prop.provenance.origin}
                      aria-expanded={open}
                      variant="bare"
                      size="inline"
                      title={prop.provenance.summary}
                      className="flex-none text-caption text-ink-faint"
                      onClick={() => setTraceOpen((o) => ({ ...o, [key]: !o[key] }))}
                    >
                      {prop.provenance.origin === 'LIVE_OVERRIDE' && (
                        <span aria-hidden className="mr-1 inline-block size-1.5 rounded-full bg-brand" />
                      )}
                      {ORIGIN_LABEL[prop.provenance.origin]}
                    </Button>
                  )}
                </div>
                {refused && (
                  <div
                    data-testid={`mount-prop-hint-${key}`}
                    role="alert"
                    className="mb-1.5 ml-[84px] text-caption break-words text-accent-ink"
                  >
                    {refusal!.reason}
                  </div>
                )}
                {open && prop.provenance && (
                  <ProvenanceTrace prop={prop} id={key} onReset={() => resetMountProp(frameId, node.id, key)} />
                )}
              </div>
            )
          })}
        </div>
      ))}
    </>
  )
}

/** The Inspector for a selected node of a neutral extension mount: Design | Code tabs, preserving unsent drafts. */
export function MountInspector({ frameId, nodeId, onClose }: { frameId: string; nodeId: string; onClose: () => void }) {
  const [tab, setTab] = useState<'design' | 'code'>('design')
  const node = useStore((s) => {
    const st = s.mountFrames[frameId]
    return st ? findMountNode(st.nodes, nodeId) : null
  })
  const refusal = useStore((s) => s.mountFrames[frameId]?.refusal ?? null)
  const stackCatalog = useStore((s) => s.mountFrames[frameId]?.stackCatalog ?? null)
  const source = useStore((s) => s.mountFrames[frameId]?.source ?? null)
  const sourceDraft = useMountDrafts((s) => (source ? s.sources[mountSourceKey(frameId, source.filePath)] : undefined))
  const sourceDirty = !!source && sourceDraft !== undefined && sourceDraft !== source.content

  return (
    <div data-testid="mount-inspector" className="flex min-h-0 flex-1 flex-col">
      <PanelTabsRoot value={tab} onValueChange={(v) => setTab(v === 'code' ? 'code' : 'design')}>
        <PanelHeader className="pl-2">
          <PanelTabs>
            <PanelTab value="design" data-testid="mount-tab-design" onClick={() => setTab('design')}>
              Design
            </PanelTab>
            <PanelTab
              value="code"
              data-testid="mount-tab-code"
              data-dirty={sourceDirty || undefined}
              onClick={() => setTab('code')}
            >
              Code
              {sourceDirty && (
                <span
                  data-testid="mount-tab-code-dirty"
                  aria-label="Unsaved code edits"
                  className="size-1.5 rounded-full bg-brand"
                />
              )}
            </PanelTab>
          </PanelTabs>
          <PanelClose onClick={onClose} />
        </PanelHeader>
        <div className="flex flex-none items-center gap-[7px] border-b border-line-soft px-3 py-2.5">
          <span className="grid size-5 flex-none place-items-center text-ink-faint">
            <LayerKindIcon kind={node?.kind === 'text' ? 'text' : node?.kind === 'image' ? 'image' : 'box'} />
          </span>
          <div className="min-w-0 flex-1">
            <div data-testid="mount-inspector-name" className="truncate text-label font-medium text-ink">
              {node?.name ?? nodeId}
            </div>
            {node && <div className="truncate font-mono text-caption text-ink-faint">{node.kind}</div>}
          </div>
        </div>
        <PanelTabPanel value="design">
          <PanelBody>
            {node ? (
              /* drafts live in the draft store by frame, node and prop, so changing selection keeps them */
              <Body key={node.id} frameId={frameId} node={node} refusal={refusal} stackCatalog={stackCatalog} />
            ) : (
              <div className="px-3 py-3 text-caption text-ink-soft">This node is no longer in the mounted page.</div>
            )}
          </PanelBody>
        </PanelTabPanel>
        <PanelTabPanel value="code">
          <PanelBody>
            <MountSourceEditor frameId={frameId} />
          </PanelBody>
        </PanelTabPanel>
      </PanelTabsRoot>
    </div>
  )
}
