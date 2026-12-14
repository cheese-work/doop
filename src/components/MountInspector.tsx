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
  sharedEditComponent,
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
import { MountComponentDrillIn } from './MountComponents'
import { popOutMountComponent } from '../lib/mountComponents'
import { setMountEnv, setMountPlayback } from '../lib/neutralMountBridge'
import { PanelBody, PanelClose, PanelHeader, PanelTab, PanelTabPanel, PanelTabs, PanelTabsRoot } from './ui/panel'
import { Input } from './ui/input'
import { NumberField, SelectField } from './ui/property-field'
import { Button } from './ui/button'
import { Textarea } from './ui/textarea'
import { EyeClosedIcon, EyeIcon, PlusIcon, XIcon } from './ui/icons'
import * as Popover from '@radix-ui/react-popover'
import Color from 'colorjs.io'

const HEX = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i
const field = 'min-w-0 flex-1'

function ColorPicker({
  value,
  disabled,
  testid,
  onChange,
}: {
  value: string
  disabled: boolean
  testid: string
  onChange: (value: string) => void
}) {
  const color = new Color(HEX.test(value) ? value : '#000000')
  const [h, s, v] = color.to('hsv').coords.map((n) => (Number.isFinite(n) ? n : 0)) as [number, number, number]
  const alpha = color.alpha
  const update = (hue: number, saturation: number, brightness: number, opacity: number) => {
    const rgb = new Color('hsv', [hue, saturation, brightness], opacity).to('srgb').coords
    const hex = rgb
      .map((n) =>
        Math.round(Math.max(0, Math.min(1, n ?? 0)) * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
    const a = Math.round(opacity * 255)
    onChange(`#${hex}${a < 255 ? a.toString(16).padStart(2, '0') : ''}`)
  }
  const pick = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    update(
      h,
      Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100)),
      Math.max(0, Math.min(100, (1 - (e.clientY - r.top) / r.height) * 100)),
      alpha,
    )
  }
  return (
    <Popover.Root modal>
      <Popover.Trigger asChild>
        <Button
          variant="bare"
          size="inline"
          type="button"
          data-testid={`${testid}-picker`}
          aria-label="Choose color"
          disabled={disabled}
          className="size-6 flex-none rounded-control border border-line-soft"
          style={{ backgroundColor: value }}
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          data-testid="mount-color-popover"
          side="left"
          sideOffset={8}
          className="z-[100] w-56 rounded-control border border-line-soft bg-surface p-3 shadow-float"
        >
          <div
            data-testid="mount-color-area"
            aria-hidden="true"
            className="relative h-28 cursor-crosshair touch-none rounded-control"
            style={{
              background: `linear-gradient(to top, black, transparent), linear-gradient(to right, white, hsl(${h} 100% 50%))`,
            }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              pick(e)
            }}
            onPointerMove={(e) => {
              if (e.buttons) pick(e)
            }}
          >
            <span
              data-testid="mount-color-indicator"
              className="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.55)]"
              style={{
                left: `${Math.max(0, Math.min(100, s))}%`,
                top: `${Math.max(0, Math.min(100, 100 - v))}%`,
                backgroundColor: HEX.test(value) ? value : '#000000',
              }}
            />
          </div>
          {(
            [
              ['Hue', h, 360],
              ['Saturation', s, 100],
              ['Brightness', v, 100],
              ['Alpha', alpha * 100, 100],
            ] as const
          ).map(([label, n, max], i) => (
            <label key={label} className="mt-1 flex items-center gap-2 text-caption">
              {label}
              <Input
                variant="bare"
                inputSize="auto"
                aria-label={label}
                type="range"
                min="0"
                max={max}
                value={n}
                className="min-w-0 flex-1"
                onChange={(e) => {
                  const x = Number(e.target.value)
                  update(i === 0 ? x : h, i === 1 ? x : s, i === 2 ? x : v, i === 3 ? x / 100 : alpha)
                }}
              />
            </label>
          ))}
          <div className="mt-2 flex gap-1">
            {['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff'].map((c) => (
              <Button
                variant="bare"
                size="inline"
                key={c}
                type="button"
                aria-label={c}
                className="size-6 rounded-control border border-line-soft"
                style={{ backgroundColor: c }}
                onClick={() => onChange(c)}
              />
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function RefusalBadge({
  frameId,
  nodeId,
  ownership,
  usedInCount,
  reason,
  unlocked,
  onToggle,
}: {
  frameId: string
  nodeId: string
  ownership: string
  usedInCount: number
  reason: string
  unlocked: boolean
  onToggle: () => void
}) {
  const [popping, setPopping] = useState(false)
  const matchingComponentId = useStore((s) => {
    const comps = s.mountFrames[frameId]?.components ?? []
    const hit = comps.find((c) => c.instanceNodeIds.includes(nodeId) || c.internalNodeIds.includes(nodeId))
    return hit?.id ?? null
  })
  return (
    <div
      data-testid="mount-refusal-badge"
      data-ownership={ownership}
      role="status"
      className="mx-3 mt-2.5 rounded-control border border-accent-ink/30 bg-accent-ink/10 p-2 text-caption break-words text-accent-ink"
    >
      <div className="font-medium">
        {unlocked ? 'Editing shared' : `Not editable here · ${ownership}`}
        <span data-testid="mount-refusal-used-in"> · Used in {usedInCount} places</span>
      </div>
      <div className="mt-0.5 text-ink-soft">{reason}</div>
      {ownership === 'SHARED_COMPONENT' && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <Button variant="bare" size="inline" onClick={onToggle}>
            {unlocked ? 'Lock again' : `Edit shared (updates ${usedInCount} places)`}
          </Button>
          {matchingComponentId && (
            <Button
              data-testid="mount-refusal-popout"
              variant="bare"
              size="inline"
              disabled={popping}
              className="text-brand hover:underline"
              onClick={() => {
                setPopping(true)
                void popOutMountComponent(frameId, matchingComponentId).finally(() => setPopping(false))
              }}
            >
              {popping ? 'Popping out…' : 'Pop out to canvas'}
            </Button>
          )}
        </div>
      )}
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
  const discardOnEscape = (e: { key: string; stopPropagation: () => void }) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onDraft(undefined)
    }
  }
  const testid = `mount-prop-${id}`
  if (prop.kind === 'select') {
    const modes: Record<string, string> = { wrapContent: 'Hug', matchParent: 'Fill', fixed: 'Fixed' }
    const options = (prop.options ?? [String(prop.value)]).map((o) => ({
      value: o,
      label: (id === 'widthMode' || id === 'heightMode' ? modes[o] : undefined) ?? o,
    }))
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
    return (
      <>
        <ColorPicker
          value={shown}
          disabled={disabled}
          testid={testid}
          onChange={(value) => {
            onDraft(value)
            onCommit(value)
          }}
        />
        <Input
          variant="field"
          inputSize="auto"
          data-testid={testid}
          className="min-w-[9ch] flex-1"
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
  const ready = useStore((s) => s.mountFrames[frameId]?.ready ?? false)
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
  const [confirmReset, setConfirmReset] = useState(false)
  const cursorLine = cursor?.key === anchorKey ? cursor.line : null
  const diffOpen = diff !== null && collapsedDiff !== diff

  useEffect(() => {
    if (ready && !source)
      sendToMount(frameId, { type: 'host:requestSource', ...(selectedId ? { nodeId: selectedId } : {}) })
  }, [frameId, ready, selectedId, source])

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
    <div data-testid="mount-source" className="flex h-full min-h-0 flex-col px-3 py-2.5">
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
      <div className="relative flex min-h-[380px] flex-1 overflow-hidden rounded-control border border-line-soft bg-sub">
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
              if (e.key === 'Escape') {
                e.stopPropagation()
                useMountDrafts.getState().clearSourceDraft(frameId, source.filePath)
              }
            }}
            onScroll={(e) => {
              const shift = `translateY(${-e.currentTarget.scrollTop}px)`
              if (gutterInner.current) gutterInner.current.style.transform = shift
              if (highlightTrack.current) highlightTrack.current.style.transform = shift
            }}
            className="absolute inset-0 block h-full w-full resize-none font-mono text-caption"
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
        <Button
          data-testid="mount-source-reset"
          variant="bare"
          size="pill"
          disabled={source.readOnly || status === 'applying' || (!dirty && !source.modified && status !== 'applied')}
          onClick={() => setConfirmReset(true)}
        >
          Reset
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
      {confirmReset && (
        <div
          role="alertdialog"
          aria-label="Reset code to original?"
          className="mt-2 flex flex-wrap items-center gap-2 text-caption"
        >
          <span>Reset code to original?</span>
          <Button
            data-testid="mount-source-reset-confirm"
            variant="brand"
            size="pill"
            onClick={() => {
              if (!sendToMount(frameId, { type: 'host:reset', filePath: source.filePath })) return
              useStore.getState().patchMountFrame(frameId, { ready: false })
              useMountDrafts.getState().clearSourceDraft(frameId, source.filePath)
              useStore
                .getState()
                .patchMountFrame(frameId, { sourceStatus: 'idle', sourceMessage: null, sourceDiff: null, source: null })
              setConfirmReset(false)
            }}
          >
            Confirm reset
          </Button>
          <Button
            data-testid="mount-source-reset-cancel"
            variant="bare"
            size="pill"
            onClick={() => setConfirmReset(false)}
          >
            Cancel
          </Button>
        </div>
      )}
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
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLDivElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const items = node.stack ?? []
  const catalogItems = catalog?.items ?? []
  const filtered = catalogItems.filter((item) =>
    `${item.name} ${item.summary ?? ''} ${item.sourceRef ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const ordered = (from: number, to: number) => {
    if (from < 0 || to < 0 || from === to || from >= items.length || to >= items.length) return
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

  /* Smooth pointer-based drag-to-reorder: works reliably across mouse, macOS trackpad, Chrome, Brave & Safari
     without HTML5 DnD quirks or redundant up/down arrow buttons. */
  const startPointerReorder = (e: React.PointerEvent, itemId: string, fromIndex: number) => {
    if (e.button !== 0 || items.length <= 1) return
    const target = e.target as HTMLElement | null
    if (target?.closest('button')) return
    e.preventDefault()
    e.stopPropagation()
    const startY = e.clientY
    let dragging = false
    let latestTo = fromIndex

    const computeTargetIndex = (clientY: number): number => {
      const container = listRef.current
      if (!container) return fromIndex
      const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-stack-row-index]'))
      for (let i = 0; i < rows.length; i++) {
        const rect = rows[i]!.getBoundingClientRect()
        if (clientY < rect.top + rect.height / 2) return i
      }
      return Math.max(0, rows.length - 1)
    }

    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientY - startY) < 4) return
      if (!dragging) {
        dragging = true
        setDraggedId(itemId)
      }
      latestTo = computeTargetIndex(ev.clientY)
      setDropTargetIndex(latestTo)
    }

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
    }

    const onUp = () => {
      cleanup()
      if (dragging && latestTo !== fromIndex) {
        ordered(fromIndex, latestTo)
      }
      setDraggedId(null)
      setDropTargetIndex(null)
    }

    const onCancel = () => {
      cleanup()
      setDraggedId(null)
      setDropTargetIndex(null)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
  }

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
          <Popover.Root
            open={open}
            onOpenChange={(next) => {
              if (next) setQuery('')
              setOpen(next)
            }}
          >
            <Popover.Trigger asChild>
              <Button
                ref={addButton}
                data-testid="mount-stack-add"
                variant="bare"
                size="inline"
                aria-expanded={open}
                aria-label={`Add ${catalog?.label || 'stack item'}`}
                className="gap-1 text-caption"
              >
                <PlusIcon size={12} /> Add
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                ref={picker}
                side="left"
                align="start"
                sideOffset={10}
                collisionPadding={12}
                data-testid="mount-stack-picker"
                className="z-[120] w-[264px] rounded-control border border-line bg-surface p-2 shadow-pop outline-none"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
              >
                <Input
                  data-testid="mount-stack-search"
                  aria-label={`Search ${catalog?.label || 'stack catalog'}`}
                  placeholder="Search modifiers…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="h-8 rounded-control border border-line-soft bg-sub px-2 text-caption"
                  autoFocus
                />
                <div className="mt-2 max-h-[320px] overflow-y-auto overscroll-contain">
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
                            className="justify-start rounded-row px-2 py-1.5 text-left text-caption text-ink hover:bg-sub"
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
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
      </div>
      <div ref={listRef} className="flex flex-col gap-1">
        {items.map((item, index) => (
          <div
            key={item.id}
            data-testid={`mount-stack-item-${item.id}`}
            data-stack-row-index={index}
            onPointerDown={(event) => startPointerReorder(event, item.id, index)}
            className={`flex min-w-0 items-center gap-1 rounded-control border bg-sub px-1.5 py-1 transition-colors ${
              draggedId === item.id
                ? 'border-brand opacity-50'
                : dropTargetIndex === index && draggedId !== null
                  ? 'border-brand ring-1 ring-brand/60'
                  : 'border-line-soft'
            } ${items.length > 1 ? 'cursor-grab active:cursor-grabbing' : ''}`}
          >
            <span
              aria-hidden="true"
              title={items.length > 1 ? 'Drag to reorder' : undefined}
              className="select-none px-1 text-ink-faint"
            >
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
  const [unlocked, setUnlocked] = useState(false)
  const sections = groupMountProps(node)
  /* inside a component drill-in its own internals take edits for every instance */
  const shared = useStore((s) => sharedEditComponent(s.mountFrames[frameId], node))
  const shownRefusal =
    refusal && refusal.nodeId === node.id && isOwnershipRefusal(refusal)
      ? refusal
      : node.ownership !== 'LOCAL' && !shared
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
          frameId={frameId}
          nodeId={node.id}
          ownership={shownRefusal.ownership}
          usedInCount={shownRefusal.usedInCount}
          reason={shownRefusal.reason}
          unlocked={unlocked}
          onToggle={() => setUnlocked((v) => !v)}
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
            const mode =
              key === 'widthDp' ? node.props.widthMode : key === 'heightDp' ? node.props.heightMode : undefined
            const blocked = !!mountEditRefusal(node, key, shared ?? unlocked) || (!!mode && mode.value !== 'fixed')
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
                      onCommit={(value) => setMountProp(frameId, node.id, key, value, unlocked)}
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
export function MountInspector({
  frameId,
  nodeId,
  onClose,
  tab,
  onTabChange,
}: {
  frameId: string
  nodeId: string
  onClose: () => void
  tab: 'design' | 'code'
  onTabChange: (tab: 'design' | 'code') => void
}) {
  const node = useStore((s) => {
    const st = s.mountFrames[frameId]
    return st ? findMountNode(st.nodes, nodeId) : null
  })
  const refusal = useStore((s) => s.mountFrames[frameId]?.refusal ?? null)
  const stackCatalog = useStore((s) => s.mountFrames[frameId]?.stackCatalog ?? null)
  const source = useStore((s) => s.mountFrames[frameId]?.source ?? null)
  const sourceDraft = useMountDrafts((s) => (source ? s.sources[mountSourceKey(frameId, source.filePath)] : undefined))
  const sourceDirty = !!source && sourceDraft !== undefined && sourceDraft !== source.content

  const mountState = useStore((s) => s.mountFrames[frameId] ?? null)
  const hasPreview = Boolean(
    mountState && (mountState.capabilities.includes('env') || mountState.capabilities.includes('playback')),
  )

  return (
    <div data-testid="mount-inspector" className="flex min-h-0 flex-1 flex-col">
      <PanelTabsRoot
        value={tab}
        onValueChange={(v) => onTabChange(v === 'code' ? 'code' : 'design')}
        className="flex min-h-0 flex-1 flex-col"
      >
        <PanelHeader className="pl-2">
          <PanelTabs>
            <PanelTab value="design" data-testid="mount-tab-design">
              Design
            </PanelTab>
            <PanelTab value="code" data-testid="mount-tab-code" data-dirty={sourceDirty || undefined}>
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
        {hasPreview && mountState && tab === 'design' && (
          <div className="flex flex-none flex-col gap-1.5 border-b border-line-soft px-3 py-2">
            {mountState.capabilities.includes('env') && (
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex gap-1">
                  {(['light', 'dark'] as const).map((mode) => (
                    <Button
                      key={mode}
                      variant="bare"
                      className={`h-6 rounded-control px-2 text-micro capitalize ${
                        mountState.env.theme === mode ? 'bg-brand text-white' : 'bg-sub text-ink-soft hover:text-ink'
                      }`}
                      onClick={() => setMountEnv(frameId, { theme: mode })}
                    >
                      {mode}
                    </Button>
                  ))}
                </div>
                <div className="flex gap-0.5">
                  {([0.85, 1, 1.25, 1.5] as const).map((sc) => (
                    <Button
                      key={sc}
                      variant="bare"
                      className={`h-6 rounded-control px-1.5 text-micro tabular-nums ${
                        Math.abs(mountState.env.fontScale - sc) < 0.01
                          ? 'bg-brand text-white'
                          : 'bg-sub text-ink-soft hover:text-ink'
                      }`}
                      onClick={() => setMountEnv(frameId, { fontScale: sc })}
                    >
                      {sc}×
                    </Button>
                  ))}
                </div>
              </div>
            )}
            {mountState.capabilities.includes('playback') && (
              <div className="flex items-center justify-between gap-1.5">
                <Button
                  data-testid="mount-playback-toggle"
                  variant="bare"
                  aria-label={mountState.playback.paused ? 'Play' : 'Pause'}
                  className={`h-6 rounded-control px-2 text-micro ${
                    mountState.playback.paused ? 'bg-brand text-white' : 'bg-sub text-ink hover:bg-paper-deep'
                  }`}
                  onClick={() => setMountPlayback(frameId, { paused: !mountState.playback.paused })}
                >
                  {mountState.playback.paused ? 'Play' : 'Pause'}
                </Button>
                <div className="flex gap-0.5">
                  {([0.25, 0.5, 1] as const).map((r) => (
                    <Button
                      key={r}
                      variant="bare"
                      className={`h-6 rounded-control px-1.5 text-micro tabular-nums ${
                        Math.abs(mountState.playback.rate - r) < 0.01
                          ? 'bg-brand text-white'
                          : 'bg-sub text-ink-soft hover:text-ink'
                      }`}
                      onClick={() => setMountPlayback(frameId, { rate: r })}
                    >
                      {r}×
                    </Button>
                  ))}
                  <Button
                    variant="bare"
                    className="h-6 rounded-control bg-sub px-1.5 text-micro text-ink-soft hover:text-ink"
                    onClick={() => setMountPlayback(frameId, { stepMs: 16 })}
                  >
                    +16ms
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
        <MountComponentDrillIn frameId={frameId} />
        <PanelTabPanel value="design">
          <PanelBody>
            {node ? (
              /* drafts live in the draft store by frame, node and prop, so changing selection keeps them */
              <Body
                key={`${frameId}:${node.id}:${node.ownership}`}
                frameId={frameId}
                node={node}
                refusal={refusal}
                stackCatalog={stackCatalog}
              />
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
