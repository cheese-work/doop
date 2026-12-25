import { canEditOpenCanvas, useStore } from '../lib/store'
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { mountDraftKey, mountSourceKey, useMountDrafts } from '../lib/mountDrafts'
import { cancelSourceApply } from '../lib/mountLiveApply'
import { restoreMountInspectorScroll, saveMountInspectorScroll, syncCodeScroll } from '../lib/mountInspectorView'
import {
  applyMountSource,
  holdMountSource,
  queueMountSource,
  findMountNode,
  isOwnershipRefusal,
  mountEditRefusal,
  addMountStackItem,
  removeMountStackItem,
  reorderMountStack,
  resetMountProp,
  sharedEditComponent,
  requestMountSource,
  sendToMount,
  setMountProp,
  toggleMountStackItem,
  undoMountStack,
  type MountNode,
  type MountProp,
  type MountPropLayer,
  type MountRefusal,
  type MountStackCatalog,
} from '../lib/neutralMountBridge'
import {
  SIZING_MODE_LABELS,
  inspectorSections,
  isSizingMode,
  provenancePill,
  shortFieldLabel,
} from '../lib/mountInspectorLayout'
import { cn } from '@/lib/utils'
import { MAX_HIGHLIGHT_CHARS, isKotlinLanguage, tokenizeKotlin } from '../lib/codeSyntax'
import { LayerKindIcon } from './LayerKindIcon'
import { MountComponentDrillIn } from './MountComponents'
import { popOutMountComponent } from '../lib/mountComponents'
import { PanelBody, PanelClose, PanelHeader, PanelTab, PanelTabPanel, PanelTabs, PanelTabsRoot } from './ui/panel'
import { Input } from './ui/input'
import { NumberField, PropertyScrubContext, SelectField } from './ui/property-field'
import { Button } from './ui/button'
import { Textarea } from './ui/textarea'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EyeClosedIcon,
  EyeIcon,
  HistoryIcon,
  LockIcon,
  PlusIcon,
  XIcon,
} from './ui/icons'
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
      className="mb-1.5 rounded-control border border-line-soft bg-sub p-2 text-caption"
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
  if (prop.unavailable) {
    return (
      <span
        data-testid={testid}
        data-unavailable="true"
        title={shown}
        className="flex h-6 min-w-0 flex-1 items-center truncate rounded-control border border-dashed border-line bg-sub/60 px-2 text-caption italic text-ink-faint"
      >
        {shown}
      </span>
    )
  }
  if (prop.kind === 'select' && isSizingMode(id, prop)) {
    return (
      <div
        data-testid={testid}
        role="radiogroup"
        aria-label={prop.label}
        className="flex h-6 min-w-0 flex-1 items-center rounded-pill bg-paper-deep/70 p-0.5"
      >
        {(prop.options ?? []).map((option) => {
          const active = shown === option
          return (
            <Button
              key={option}
              variant="bare"
              size="inline"
              role="radio"
              aria-checked={active}
              data-testid={`${testid}-${option}`}
              disabled={disabled}
              className={cn(
                'h-5 flex-1 rounded-pill px-1.5 py-0 text-micro leading-none',
                active ? 'bg-surface font-medium text-ink shadow-ring' : 'text-ink-faint hover:text-ink-soft',
              )}
              onClick={() => {
                onDraft(option)
                onCommit(option)
              }}
            >
              {SIZING_MODE_LABELS[option]}
            </Button>
          )
        })}
      </div>
    )
  }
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
/* the textarea and the syntax layer under it must lay text out identically */
const CODE_TEXT: CSSProperties = {
  fontSize: 11,
  lineHeight: `${CODE_LINE_HEIGHT}px`,
  padding: `${CODE_PAD}px 8px`,
  whiteSpace: 'pre',
  tabSize: 2,
  fontVariantLigatures: 'none',
}

/** Moves the gutter, the range band and the syntax layer with the textarea's scroll. */
function syncCodeLayers(
  el: HTMLTextAreaElement,
  gutter: HTMLElement | null,
  band: HTMLElement | null,
  code: HTMLElement | null,
) {
  const shift = `translateY(${-el.scrollTop}px)`
  if (gutter) gutter.style.transform = shift
  if (band) band.style.transform = shift
  if (code) code.style.transform = `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`
}

/** The mounted file, with synced line numbers, active line highlight, syntax coloring, and collapsible applied diff preview. */
export function MountSourceEditor({ frameId }: { frameId: string }) {
  const source = useStore((s) => s.mountFrames[frameId]?.source ?? null)
  const selectedId = useStore((s) => s.mountFrames[frameId]?.selectedId ?? null)
  const selectedName = useStore((s) => s.mountFrames[frameId]?.selectedNode?.name ?? null)
  const status = useStore((s) => s.mountFrames[frameId]?.sourceStatus ?? 'idle')
  const message = useStore((s) => s.mountFrames[frameId]?.sourceMessage ?? null)
  const diff = useStore((s) => s.mountFrames[frameId]?.sourceDiff ?? null)
  const liveFile = useStore((s) => s.mountFrames[frameId]?.sourceLive ?? null)
  const composing = useRef(false)
  const draft = useMountDrafts((s) => (source ? s.sources[mountSourceKey(frameId, source.filePath)] : undefined))
  const area = useRef<HTMLTextAreaElement>(null)
  const gutterInner = useRef<HTMLDivElement>(null)
  const highlightTrack = useRef<HTMLDivElement>(null)
  const codeLayer = useRef<HTMLPreElement>(null)
  const shown = draft ?? source?.content ?? ''
  const language = source?.language
  const filePath = source?.filePath
  /* RC-61: Kotlin only, and plain text past the size cap so huge files stay responsive */
  const tokens = useMemo(
    () => (isKotlinLanguage(language, filePath) && shown.length <= MAX_HIGHLIGHT_CHARS ? tokenizeKotlin(shown) : null),
    [language, filePath, shown],
  )
  const highlighted = tokens !== null
  /* RC-59: the selected layer's whole owning call, and only when this answer is about that layer */
  const own = source !== null && (source.nodeId === undefined || source.nodeId === selectedId)
  const range = !own ? null : (source.highlightRange ?? null)
  const line = !own ? null : (range?.startLine ?? source.highlightLine ?? null)
  const lastLine = range?.endLine ?? line
  const anchorKey = `${selectedId ?? ''}|${source?.filePath ?? ''}:${line ?? ''}`
  const [cursor, setCursor] = useState<{ key: string; line: number } | null>(null)
  /* a caret belongs to one layer in one file: another layer or file drops it, so coming back shows the call again */
  const caretScope = `${selectedId ?? ''}|${source?.filePath ?? ''}`
  const [seenScope, setSeenScope] = useState(caretScope)
  if (seenScope !== caretScope) {
    setSeenScope(caretScope)
    setCursor(null)
  }
  /* stays shut while live edits bring one diff after another */
  const [diffShut, setDiffShut] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const cursorLine = cursor?.key === anchorKey ? cursor.line : null
  const diffOpen = diff !== null && !diffShut

  useEffect(() => {
    if (!source) requestMountSource(frameId, selectedId ? { nodeId: selectedId } : {})
  }, [frameId, selectedId, source])

  useEffect(() => {
    /* not under the person's caret: a live apply brings the range back while they type */
    if (line && area.current && document.activeElement !== area.current) {
      area.current.scrollTop = Math.max(0, (line - 3) * CODE_LINE_HEIGHT)
      syncCodeLayers(area.current, gutterInner.current, highlightTrack.current, codeLayer.current)
    }
  }, [line, source?.filePath])

  /* another file or frame: nothing typed in the one left behind is sent later by itself */
  useEffect(() => () => cancelSourceApply(frameId), [frameId, source?.filePath])

  /* a syntax layer that mounts after a scroll starts where the textarea already is */
  useEffect(() => {
    if (highlighted && area.current)
      syncCodeLayers(area.current, gutterInner.current, highlightTrack.current, codeLayer.current)
  }, [highlighted])

  if (!source) {
    return (
      <div data-testid="mount-source-empty" className="px-3 py-3 text-caption text-ink-soft">
        No source file reported for this selection.
      </div>
    )
  }

  const dirty = draft !== undefined && draft !== source.content
  const lineCount = Math.max(1, shown.split('\n').length)
  const clamp = (n: number) => Math.min(Math.max(1, n), lineCount)
  /* an unsent edit moves lines, so the mapped call would point at other text: show the caret's line only */
  const mapped = line !== null && !dirty ? ([clamp(line), clamp(lastLine ?? line)] as const) : null
  const [activeLine, activeEnd] =
    cursorLine !== null ? [clamp(cursorLine), clamp(cursorLine)] : (mapped ?? [null, null])

  const syncCursor = (el: HTMLTextAreaElement) => {
    const pos = typeof el.selectionStart === 'number' ? el.selectionStart : 0
    setCursor({ key: anchorKey, line: el.value.slice(0, pos).split('\n').length })
  }

  return (
    <div data-testid="mount-source" className="flex h-full min-h-0 flex-col px-3 py-2.5">
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="text-caption font-medium uppercase tracking-wide text-ink-faint">Source</span>
        {mapped && cursorLine === null && selectedName && (
          <span data-testid="mount-source-node" className="truncate text-caption text-ink-soft">
            {selectedName}
          </span>
        )}
        <span
          data-testid="mount-source-path"
          className="min-w-0 flex-1 truncate text-right font-mono text-caption text-ink-faint"
          title={source.filePath}
        >
          {source.filePath}
          {activeLine ? `:${activeLine}${activeEnd !== activeLine ? `–${activeEnd}` : ''}` : ''}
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
              const active = activeLine !== null && activeEnd !== null && num >= activeLine && num <= activeEnd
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
            {activeLine && activeEnd && (
              <div
                data-testid="mount-source-highlight"
                data-line={activeLine}
                data-start={activeLine}
                data-end={activeEnd}
                className="pointer-events-none absolute inset-x-0 bg-brand/15"
                style={{
                  top: CODE_PAD + (activeLine - 1) * CODE_LINE_HEIGHT,
                  height: (activeEnd - activeLine + 1) * CODE_LINE_HEIGHT,
                }}
              />
            )}
          </div>
          {tokens && (
            <pre
              ref={codeLayer}
              data-testid="mount-source-code"
              data-highlighted="kotlin"
              aria-hidden="true"
              className="pointer-events-none absolute left-0 top-0 m-0 min-h-full min-w-full select-none font-mono text-ink"
              style={CODE_TEXT}
            >
              {tokens.map((tok, idx) =>
                tok.kind === 'plain' ? (
                  tok.text
                ) : (
                  <span key={idx} data-token={tok.kind} style={{ color: `var(--syntax-${tok.kind})` }}>
                    {tok.text}
                  </span>
                ),
              )}
            </pre>
          )}
          <Textarea
            variant="bare"
            ref={area}
            data-testid="mount-source-editor"
            data-language={source.language}
            data-syntax={tokens ? 'kotlin' : 'plain'}
            spellCheck={false}
            wrap="off"
            readOnly={source.readOnly}
            value={shown}
            onChange={(e) => {
              useMountDrafts.getState().setSourceDraft(frameId, source.filePath, e.target.value)
              syncCursor(e.currentTarget)
              if (!composing.current) queueMountSource(frameId)
            }}
            onCompositionStart={() => {
              composing.current = true
              holdMountSource(frameId)
            }}
            onCompositionEnd={() => {
              composing.current = false
              queueMountSource(frameId)
            }}
            onClick={(e) => syncCursor(e.currentTarget)}
            onKeyUp={(e) => syncCursor(e.currentTarget)}
            onSelect={(e) => syncCursor(e.currentTarget)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                e.stopPropagation()
                useMountDrafts.getState().clearSourceDraft(frameId, source.filePath)
              }
            }}
            onScroll={(e) =>
              syncCodeLayers(e.currentTarget, gutterInner.current, highlightTrack.current, codeLayer.current)
            }
            className={cn(
              'absolute inset-0 block h-full w-full resize-none font-mono text-caption md:text-caption',
              tokens && 'selection:bg-brand/25 selection:text-transparent',
            )}
            style={tokens ? { ...CODE_TEXT, color: 'transparent', caretColor: 'var(--ink)' } : CODE_TEXT}
          />
        </div>
      </div>
      <div className="mt-1.5 flex items-center gap-1.5">
        {/* typed edits send themselves: this is for a draft nobody typed here, or a retry */}
        {!source.readOnly && dirty && status !== 'applying' && (status === 'error' || liveFile !== source.filePath) && (
          <Button
            data-testid="mount-source-apply"
            variant="brand"
            size="pill"
            onClick={() => applyMountSource(frameId, shown)}
          >
            Apply
          </Button>
        )}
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
            onClick={() => setDiffShut((shut) => !shut)}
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

const UNKEYED_SINGLE_STACK_ARGS = new Set(['value', 'all', 'size', 'shape', 'alignment', 'color', 'brush'])

function formatStackArgs(name: string, args: Record<string, unknown>): string {
  const entries = Object.entries(args)
  if (entries.length === 0) return ''
  if (entries.length === 1) {
    const [k, v] = entries[0]!
    if (k === name || UNKEYED_SINGLE_STACK_ARGS.has(k)) return `(${String(v)})`
  }
  return `(${entries.map(([k, v]) => `${k}=${String(v)}`).join(', ')})`
}

function StackSection({
  frameId,
  node,
  catalog,
  folded,
  onToggle,
  readOnly,
  refusal,
}: {
  frameId: string
  node: MountNode
  catalog: MountStackCatalog | null
  folded: boolean
  onToggle: () => void
  /* a view-only visitor, or a node whose change would reach other places: every control is off (RC-197) */
  readOnly: boolean
  /* why the mount refused the last stack change on this node */
  refusal: string | null
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const picker = useRef<HTMLDivElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const items = node.stack ?? []
  /* an item moves only past an editable neighbour, so authored (read-only) items keep their places */
  const movable = (from: number, to: number) => !readOnly && !!items[from]?.editable && !!items[to]?.editable
  const canReorder = !readOnly && items.filter((entry) => entry.editable).length > 1
  const catalogItems = catalog?.items ?? []
  const filtered = catalogItems.filter((item) =>
    `${item.name} ${item.summary ?? ''} ${item.sourceRef ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const ordered = (from: number, to: number) => {
    if (from < 0 || to < 0 || from === to || from >= items.length || to >= items.length) return
    if (items.slice(Math.min(from, to), Math.max(from, to) + 1).some((entry) => !entry.editable)) return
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
      const target = event.target as Node
      if (!picker.current?.contains(target) && !addButton.current?.contains(target)) {
        setOpen(false)
        event.stopPropagation()
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [open])

  return (
    <section
      data-testid="mount-stack-section"
      data-open={!folded}
      className="relative border-b border-line-soft px-3 py-2.5"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <SectionHeader
        id="modifiers"
        label={catalog?.label || 'Modifiers'}
        open={!folded}
        onToggle={onToggle}
        trailing={
          !folded &&
          catalogItems.length > 0 && (
            <span className="flex items-center gap-2">
              <Button
                data-testid="mount-stack-undo"
                variant="bare"
                size="inline"
                aria-label={`Undo the last ${catalog?.label || 'stack'} change`}
                title="Undo the last change"
                disabled={readOnly || !node.stackUndo}
                onClick={() => undoMountStack(frameId, node.id)}
                className="gap-1 text-caption"
              >
                <HistoryIcon size={12} /> Undo
              </Button>
              <Button
                ref={addButton}
                data-testid="mount-stack-add"
                variant="bare"
                size="inline"
                aria-expanded={open}
                aria-label={`Add ${catalog?.label || 'stack item'}`}
                disabled={readOnly}
                onClick={() => {
                  setQuery('')
                  setOpen((value) => !value)
                }}
                className="gap-1 text-caption"
              >
                <PlusIcon size={12} /> Add
              </Button>
            </span>
          )
        }
      />
      {!folded && (
        <>
          <div className="flex flex-col gap-1">
            {items.map((item, index) => (
              <div
                key={item.id}
                data-testid={`mount-stack-item-${item.id}`}
                draggable={canReorder && item.editable}
                onDragStart={(event) => {
                  if (!canReorder) return
                  setDraggedId(item.id)
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', item.id)
                }}
                onDragEnd={() => setDraggedId(null)}
                onDragOver={(event) => {
                  if (canReorder && item.editable && draggedId && draggedId !== item.id) event.preventDefault()
                }}
                onDrop={(event) => {
                  if (!canReorder) return
                  event.preventDefault()
                  const sourceId = draggedId || event.dataTransfer.getData('text/plain')
                  const from = items.findIndex((candidate) => candidate.id === sourceId)
                  if (from >= 0 && from !== index) ordered(from, index)
                  setDraggedId(null)
                }}
                className={`flex min-w-0 items-center gap-1 rounded-control border border-line-soft bg-sub px-1.5 py-1 ${draggedId === item.id ? 'opacity-50' : ''}`}
              >
                <span
                  aria-hidden="true"
                  className={
                    canReorder && item.editable
                      ? 'cursor-grab select-none px-1 text-ink-faint'
                      : 'select-none px-1 text-micro tabular-nums text-ink-faint'
                  }
                >
                  {canReorder && item.editable ? '⠿' : `${index + 1}.`}
                </span>
                {item.preview && (
                  /* the live dot the Design values wear for a preview override: the chip keeps its width for the call */
                  <span
                    data-testid={`mount-stack-preview-${item.id}`}
                    role="img"
                    aria-label="Preview"
                    title="Added in the preview only: the Kotlin source is unchanged"
                    className="size-1.5 flex-none rounded-full bg-brand"
                  />
                )}
                <span
                  data-testid={`mount-stack-chip-${item.id}`}
                  className={`min-w-0 flex-1 break-words text-caption ${item.enabled ? 'text-ink' : 'text-ink-faint line-through'}`}
                  title={item.sourceRef ?? `${item.name}${formatStackArgs(item.name, item.args)}`}
                >
                  {item.name}
                  {formatStackArgs(item.name, item.args)}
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
                  disabled={!movable(index, index - 1)}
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
                  disabled={!movable(index, index + 1)}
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
                  disabled={readOnly || !item.editable}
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
                  disabled={readOnly || !item.editable}
                  onClick={() => removeMountStackItem(frameId, node.id, item.id)}
                >
                  <XIcon size={12} />
                </Button>
              </div>
            ))}
            {items.length === 0 && <div className="py-1 text-caption text-ink-faint">No items</div>}
          </div>
          {node.stackCode && (
            /* what the mount previews, as its own code: read-only, the source is unchanged */
            <pre
              data-testid="mount-stack-code"
              aria-label="Preview code, read-only"
              title="Preview only: the source is unchanged"
              className="mt-1.5 whitespace-pre-wrap break-all rounded-control bg-sub px-1.5 py-1 font-mono text-micro text-ink-faint"
            >
              {node.stackCode}
            </pre>
          )}
          {refusal && (
            <div
              data-testid="mount-stack-refusal"
              role="alert"
              className="mt-1.5 text-caption break-words text-accent-ink"
            >
              {refusal}
            </div>
          )}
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
        </>
      )}
    </section>
  )
}

const COLLAPSED_KEY = 'doop:mount-inspector-collapsed'

/** Which Inspector sections are folded away: remembered per browser, so a fold sticks across nodes. */
function useCollapsedSections() {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '{}')
      return saved && typeof saved === 'object' ? (saved as Record<string, boolean>) : {}
    } catch {
      return {}
    }
  })
  const toggle = (id: string) =>
    setCollapsed((current) => {
      const next = { ...current, [id]: !current[id] }
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next))
      } catch {
        /* a full or blocked store only costs the memory of the fold */
      }
      return next
    })
  return [collapsed, toggle] as const
}

/** The heading of a collapsible section: a chevron and its name, with an optional control at the far end. */
function SectionHeader({
  id,
  label,
  open,
  onToggle,
  trailing,
}: {
  id: string
  label: string
  open: boolean
  onToggle: () => void
  trailing?: ReactNode
}) {
  return (
    <div className="mb-1.5 flex items-center">
      <Button
        data-testid={`mount-section-toggle-${id}`}
        variant="bare"
        size="inline"
        aria-expanded={open}
        onClick={onToggle}
        className="flex-1 justify-start gap-1 text-caption font-medium uppercase tracking-wide text-ink-faint hover:text-ink"
      >
        {open ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
        {label}
      </Button>
      {trailing}
    </div>
  )
}

const PILL_TONE = {
  Token: 'bg-brand/10 text-brand',
  Shared: 'bg-warning/15 text-warning-ink',
  Local: 'bg-paper-deep text-ink-soft',
} as const

/** Where a value comes from as one word: Token, Shared or Local, with a lock while edits are refused. */
function ProvenanceChip({
  id,
  node,
  prop,
  locked,
  open,
  onToggle,
}: {
  id: string
  node: MountNode
  prop: MountProp
  locked: boolean
  open: boolean
  onToggle: () => void
}) {
  const pill = provenancePill(node.ownership, prop)
  const showLock = locked && pill !== 'Local'
  const live = prop.provenance?.origin === 'LIVE_OVERRIDE'
  const className = cn(
    'inline-flex h-4 flex-none items-center gap-1 rounded-pill px-1.5 text-micro font-medium leading-none',
    PILL_TONE[pill],
  )
  const content = (
    <>
      {live && <span aria-hidden className="inline-block size-1.5 rounded-full bg-brand" />}
      {pill}
      {showLock && <LockIcon size={9} aria-label="Locked" />}
    </>
  )
  if (!prop.provenance) {
    return (
      <span
        data-testid={`mount-prop-origin-${id}`}
        data-pill={pill}
        data-locked={showLock || undefined}
        className={className}
      >
        {content}
      </span>
    )
  }
  return (
    <Button
      data-testid={`mount-prop-origin-${id}`}
      data-origin={prop.provenance.origin}
      data-pill={pill}
      data-locked={showLock || undefined}
      aria-expanded={open}
      variant="bare"
      size="inline"
      title={prop.provenance.summary}
      className={className}
      onClick={onToggle}
    >
      {content}
    </Button>
  )
}

/** The node's padding drawn as a box inside a box, as design tools draw the spacing model. */
function BoxModel({ node }: { node: MountNode }) {
  const p = node.padding
  if (!p) return null
  const side = (name: 'top' | 'right' | 'bottom' | 'left') => (
    <span data-testid={`mount-box-model-${name}`} className="min-w-4 text-center tabular-nums">
      {p[name]}
    </span>
  )
  return (
    <div
      data-testid="mount-box-model"
      role="img"
      aria-label={`Padding ${p.top} ${p.right} ${p.bottom} ${p.left}`}
      className="mt-2 rounded-control border border-dashed border-line bg-sub px-2 py-1 text-micro text-ink-soft"
    >
      <div className="flex justify-center">{side('top')}</div>
      <div className="flex items-center gap-1.5">
        {side('left')}
        <div className="min-w-0 flex-1 truncate rounded-tag bg-brand/10 py-2 text-center tabular-nums text-brand ring-1 ring-brand/30">
          {Math.round(node.bounds.width)} × {Math.round(node.bounds.height)}
        </div>
        {side('right')}
      </div>
      <div className="flex justify-center">{side('bottom')}</div>
    </div>
  )
}

/* a slider gesture's id: unique per page load, so a mount never merges a new drag into one from before a reload */
const GESTURE_PREFIX = Math.random().toString(36).slice(2, 8)
let gestureSeq = 0
const nextGestureId = () => `g${GESTURE_PREFIX}-${++gestureSeq}`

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
  /* one slider drag is one gesture: its edits carry one id so the mount takes them back as one step (RC-197); with a gesture
     lifecycle the field no longer restores on Escape, so a cancelled drag sends each start value back within the same gesture */
  const gesture = useRef<{ id: string; start: Map<string, string | number> } | null>(null)
  const commit = (key: string, value: string | number) => {
    const g = gesture.current
    const was = node.props[key]?.value
    if (g && !g.start.has(key) && (typeof was === 'number' || typeof was === 'string')) g.start.set(key, was)
    setMountProp(frameId, node.id, key, value, unlocked, g?.id)
  }
  const scrub = {
    onStart: () => {
      gesture.current = { id: nextGestureId(), start: new Map() }
    },
    onEnd: (cancel: boolean) => {
      const g = gesture.current
      if (cancel && g)
        for (const [key, value] of g.start) {
          useMountDrafts.getState().setDraft(frameId, node.id, key, String(value))
          setMountProp(frameId, node.id, key, value, unlocked, g.id)
        }
      gesture.current = null
    },
  }
  const sections = inspectorSections(node)
  const [collapsed, toggleSection] = useCollapsedSections()
  /* inside a component drill-in its own internals take edits for every instance */
  const shared = useStore((s) => sharedEditComponent(s.mountFrames[frameId], node))
  /* a view-only visitor reads every value and its origin but edits none (RC-195) */
  const readOnly = useStore((s) => !canEditOpenCanvas(s))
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
    <PropertyScrubContext.Provider value={scrub}>
      {(node.stack !== undefined || stackCatalog !== null) && (
        <StackSection
          frameId={frameId}
          node={node}
          catalog={stackCatalog}
          folded={!!collapsed.modifiers}
          onToggle={() => toggleSection('modifiers')}
          readOnly={readOnly || node.ownership !== 'LOCAL'}
          refusal={refusal?.nodeId === node.id && refusal.key === 'stack' ? refusal.reason : null}
        />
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
      {sections.map((section) => {
        const open = !collapsed[section.id]
        const sized = section.keys.filter((k) => isSizingMode(k, node.props[k]!))
        const numbers = section.keys.filter((k) => node.props[k]!.kind === 'number')
        const rest = section.keys.filter((k) => !sized.includes(k) && !numbers.includes(k))
        const state = (key: string) => {
          const prop = node.props[key]!
          const mode = key === 'widthDp' ? node.props.widthMode : key === 'heightDp' ? node.props.heightMode : undefined
          const refused = !!mountEditRefusal(node, key, shared ?? unlocked)
          return { prop, refused, blocked: readOnly || refused || (!!mode && mode.value !== 'fixed') }
        }
        const control = (key: string) => {
          const { prop, blocked } = state(key)
          return (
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
              onCommit={(value) => commit(key, value)}
            />
          )
        }
        const chip = (key: string) => (
          <ProvenanceChip
            id={key}
            node={node}
            prop={node.props[key]!}
            locked={state(key).refused}
            open={!!traceOpen[key]}
            onToggle={() => setTraceOpen((o) => ({ ...o, [key]: !o[key] }))}
          />
        )
        /* a refused edit's reason and the open provenance trace sit right under their field */
        const extras = (key: string, indent: string) => {
          const prop = node.props[key]!
          const refused = refusal && refusal.nodeId === node.id && refusal.key === key && !isOwnershipRefusal(refusal)
          return (
            <>
              {refused && (
                <div
                  data-testid={`mount-prop-hint-${key}`}
                  role="alert"
                  className={cn('mb-1.5 text-caption break-words text-accent-ink', indent)}
                >
                  {refusal!.reason}
                </div>
              )}
              {traceOpen[key] && prop.provenance && (
                <div className={indent}>
                  <ProvenanceTrace prop={prop} id={key} onReset={() => resetMountProp(frameId, node.id, key)} />
                </div>
              )}
            </>
          )
        }
        return (
          <div
            key={section.id}
            data-testid={`mount-section-${section.id}`}
            data-open={open}
            className="border-b border-line-soft px-3 py-2.5"
          >
            <SectionHeader
              id={section.id}
              label={section.label}
              open={open}
              onToggle={() => toggleSection(section.id)}
            />
            {open && (
              <>
                {sized.map((key) => (
                  <div key={key}>
                    <div className="mb-1.5 flex items-center gap-1.5">
                      <span
                        className="w-[44px] flex-none truncate text-caption text-ink-soft"
                        title={node.props[key]!.label}
                      >
                        {key.toLowerCase().startsWith('width') ? 'Width' : 'Height'}
                      </span>
                      {control(key)}
                      {chip(key)}
                    </div>
                    {extras(key, '')}
                  </div>
                ))}
                {numbers.length > 0 && (
                  <div data-testid={`mount-grid-${section.id}`} className="mb-1.5 grid grid-cols-2 gap-x-2 gap-y-1.5">
                    {numbers.map((key) => (
                      <Fragment key={key}>
                        <div className="min-w-0">
                          <div className="mb-0.5 flex items-center justify-between gap-1">
                            <span className="truncate text-micro text-ink-faint" title={node.props[key]!.label}>
                              {shortFieldLabel(key, node.props[key]!)}
                            </span>
                            {chip(key)}
                          </div>
                          {control(key)}
                        </div>
                        {(traceOpen[key] || (refusal && refusal.nodeId === node.id && refusal.key === key)) && (
                          <div className="col-span-2">{extras(key, '')}</div>
                        )}
                      </Fragment>
                    ))}
                  </div>
                )}
                {rest.map((key) => (
                  <div key={key}>
                    <div className="mb-1.5 flex items-center gap-1.5">
                      <label className="flex min-w-0 flex-1 items-center gap-1.5">
                        <span
                          className="w-[78px] flex-none truncate text-caption text-ink-soft"
                          title={node.props[key]!.label}
                        >
                          {node.props[key]!.label}
                        </span>
                        {control(key)}
                      </label>
                      {chip(key)}
                    </div>
                    {extras(key, 'ml-[84px]')}
                  </div>
                ))}
                {section.id === 'layout' && <BoxModel node={node} />}
              </>
            )}
          </div>
        )
      })}
    </PropertyScrubContext.Provider>
  )
}

/** The person moving the pane themselves, which ends holding a restored place. `focusin` covers a Tab from
 *  outside the pane: its keydown never reaches the pane, but the browser scrolls the focused control into view. */
const TAKE_SCROLL_EVENTS = ['wheel', 'pointerdown', 'keydown', 'touchstart', 'focusin'] as const

/** Preserves vertical + horizontal scroll for an active Inspector tab pane across switches and reopen. */
export function MountScrollScope({
  scrollKey,
  targetSelector,
  children,
}: {
  scrollKey: string | null
  targetSelector: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    restoreMountInspectorScroll(ref.current, scrollKey, targetSelector)
  }, [scrollKey, targetSelector])
  useEffect(() => {
    const root = ref.current
    if (!root || !scrollKey) return
    const place = restoreMountInspectorScroll(root, scrollKey, targetSelector)
    /* RC-300: the panel animates its width when the tab changes (Code is wider than Design), so the pane
       reflows after the restore and scroll anchoring moves it. Until the person takes the scroll, every
       resize of the pane puts the restored place back. */
    const pane = place ? root.querySelector<HTMLElement>(targetSelector) : null
    const hold =
      pane && place
        ? new ResizeObserver(() => {
            pane.scrollTop = place.top
            pane.scrollLeft = place.left
          })
        : null
    if (pane) hold?.observe(pane)
    const letGo = () => hold?.disconnect()
    const onScroll = (event: Event) => {
      const el = event.target as HTMLElement | null
      if (el?.matches?.(targetSelector)) saveMountInspectorScroll(scrollKey, el.scrollTop, el.scrollLeft)
    }
    root.addEventListener('scroll', onScroll, true)
    for (const type of TAKE_SCROLL_EVENTS) root.addEventListener(type, letGo, { capture: true, passive: true })
    return () => {
      hold?.disconnect()
      root.removeEventListener('scroll', onScroll, true)
      for (const type of TAKE_SCROLL_EVENTS) root.removeEventListener(type, letGo, { capture: true })
    }
  }, [scrollKey, targetSelector])
  return (
    <div ref={ref} className="flex min-h-0 flex-1 flex-col">
      {children}
    </div>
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
  const codeScrollKey = source ? `${frameId}:${nodeId}|code:${source.filePath}:${source.highlightLine ?? ''}` : null
  useEffect(() => syncCodeScroll(codeScrollKey), [codeScrollKey])

  return (
    <div data-testid="mount-inspector" className="flex min-h-0 flex-1 flex-col">
      <PanelTabsRoot
        value={tab}
        onValueChange={(v) => onTabChange(v === 'code' ? 'code' : 'design')}
        className="flex min-h-0 flex-1 flex-col"
      >
        <PanelHeader className="pl-2">
          <PanelTabs aria-label="Inspector view">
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
        <MountComponentDrillIn frameId={frameId} />
        <PanelTabPanel value="design">
          <MountScrollScope scrollKey={`${frameId}:${nodeId}|design`} targetSelector='[data-slot="panel-body"]'>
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
          </MountScrollScope>
        </PanelTabPanel>
        <PanelTabPanel value="code">
          <MountScrollScope scrollKey={codeScrollKey} targetSelector='[data-testid="mount-source-editor"]'>
            <PanelBody>
              <MountSourceEditor frameId={frameId} />
            </PanelBody>
          </MountScrollScope>
        </PanelTabPanel>
      </PanelTabsRoot>
    </div>
  )
}
