import { useId, useState, type HTMLAttributes } from 'react'
import { cn } from '@/lib/utils'
import type { MountStackItem } from '../lib/neutralMountBridge'
import { Button } from './ui/button'
import { useCopied } from './ui/code-block'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu'
import { IconButton } from './ui/icon-button'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  EyeClosedIcon,
  EyeIcon,
  MoreHorizontalIcon,
  XIcon,
} from './ui/icons'
import { Pressable } from './ui/pressable'

type StackArg = MountStackItem['args'][string]

/* arguments that read on their own: the closed row writes their value without the key */
const UNKEYED_ARGS = new Set(['value', 'all', 'size', 'shape', 'alignment', 'color', 'brush', 'border', 'role'])

/* what Compose fills in when the code says nothing: a standard modifier's closed row leaves these out, the open row
   shows them. A project's own modifier may mean something else by the same name */
const DEFAULT_ARGS: Record<string, StackArg> = {
  alpha: 1,
  shape: 'Rectangle',
  enabled: true,
  ambientColor: '#000000',
  spotColor: '#000000',
}

const HEX_IN_TEXT = /#(?:[0-9a-f]{8}|[0-9a-f]{6})(?![0-9a-f])/gi

/** The whole call, every argument, as the Copy button gives it. */
function formatStackCall(name: string, args: MountStackItem['args']): string {
  const entries = Object.entries(args)
  if (entries.length === 0) return name
  const [first, ...rest] = entries
  if (first && rest.length === 0 && (first[0] === name || UNKEYED_ARGS.has(first[0]))) return `${name}(${first[1]})`
  return `${name}(${entries.map(([key, value]) => `${key}=${value}`).join(', ')})`
}

/* the arguments worth a closed row: no standard defaults, no `color` repeating the value under the modifier's own
   name (`border`, `background`), and no corner radius beside a circle, which already says it */
function notableArgs({ name, category, args }: MountStackItem): [string, StackArg][] {
  const standard = category === 'standard'
  return Object.entries(args).filter(([key, value]) => {
    if (standard && (DEFAULT_ARGS[key] === value || (name === 'shadow' && key === 'clip' && value === true)))
      return false
    if (key === 'cornerRadius' && args.shape === 'Circle') return false
    return !(key === 'color' && name !== 'color' && value === args[name])
  })
}

function summaryText(name: string, key: string, value: StackArg): string {
  if (value === true) return key
  const unkeyed = key === name || UNKEYED_ARGS.has(key) || /^on[A-Z]/.test(key)
  const isColor = typeof value === 'string' && value.startsWith('#')
  return unkeyed || isColor ? String(value) : `${key} ${value}`
}

function Swatched({ text }: { text: string }) {
  return (
    <>
      {text.match(HEX_IN_TEXT)?.map((color, index) => (
        <span
          key={`${color}-${index}`}
          data-testid="mount-stack-swatch"
          aria-hidden="true"
          className="mr-1 inline-block size-2.5 rounded-mark border border-line align-[-1px]"
          style={{ backgroundColor: color }}
        />
      ))}
      {text}
    </>
  )
}

function Summary({ item }: { item: MountStackItem }) {
  const notable = notableArgs(item)
  if (notable.length === 0) return null
  return (
    <span className="text-ink-faint">
      {' '}
      {notable.slice(0, 2).map(([key, value], index) => (
        <span key={key}>
          {index > 0 && ' · '}
          <Swatched text={summaryText(item.name, key, value)} />
        </span>
      ))}
      {notable.length > 2 && ' …'}
    </span>
  )
}

function Details({ id, item }: { id: string; item: MountStackItem }) {
  const [copied, copy] = useCopied()
  const entries = Object.entries(item.args)
  return (
    <div
      id={id}
      data-testid={`mount-stack-details-${item.id}`}
      className="select-text border-t border-line-soft px-2 py-1.5 text-caption"
    >
      {entries.map(([key, value]) => (
        <div key={key} className="flex gap-2 py-0.5">
          <span className="w-24 flex-none truncate text-ink-soft" title={key}>
            {key}
          </span>
          <span className="min-w-0 flex-1 break-all font-mono text-ink">
            <Swatched text={String(value)} />
          </span>
        </div>
      ))}
      {entries.length === 0 && <div className="py-0.5 text-ink-faint">No values reported</div>}
      {item.sourceRef && <div className="break-all py-0.5 font-mono text-micro text-ink-faint">{item.sourceRef}</div>}
      <Button
        data-testid={`mount-stack-copy-${item.id}`}
        variant="bare"
        size="inline"
        className="mt-1 gap-1 text-caption"
        onClick={() => copy(formatStackCall(item.name, item.args))}
      >
        {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />} {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  )
}

function Actions({
  item,
  onMoveUp,
  onMoveDown,
  onToggle,
  onRemove,
}: {
  item: MountStackItem
  onMoveUp: (() => void) | undefined
  onMoveDown: (() => void) | undefined
  onToggle: () => void
  onRemove: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton data-testid={`mount-stack-actions-${item.id}`} size="sm" aria-label={`Actions for ${item.name}`}>
          <MoreHorizontalIcon size={12} />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent width="sm">
        <DropdownMenuItem data-testid={`mount-stack-move-up-${item.id}`} disabled={!onMoveUp} onSelect={onMoveUp}>
          <ArrowUpIcon size="rail" /> Move up
        </DropdownMenuItem>
        <DropdownMenuItem data-testid={`mount-stack-move-down-${item.id}`} disabled={!onMoveDown} onSelect={onMoveDown}>
          <ArrowDownIcon size="rail" /> Move down
        </DropdownMenuItem>
        <DropdownMenuItem data-testid={`mount-stack-toggle-${item.id}`} onSelect={onToggle}>
          {item.enabled ? <EyeClosedIcon size="rail" /> : <EyeIcon size="rail" />} {item.enabled ? 'Hide' : 'Show'}
        </DropdownMenuItem>
        <DropdownMenuItem data-testid={`mount-stack-remove-${item.id}`} onSelect={onRemove}>
          <XIcon size="rail" /> Remove
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** One modifier on one line: its name and the values that matter. Opening it shows every value (RC-477). */
export function MountStackRow({
  item,
  position,
  canDrag,
  dragged,
  dragHandlers,
  actions,
}: {
  item: MountStackItem
  position: number
  canDrag: boolean
  dragged: boolean
  dragHandlers: HTMLAttributes<HTMLDivElement>
  /* absent on a row nobody can change */
  actions: Omit<Parameters<typeof Actions>[0], 'item'> | undefined
}) {
  const [open, setOpen] = useState(false)
  const detailsId = useId()
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon
  return (
    <div
      data-testid={`mount-stack-item-${item.id}`}
      /* an open row does not drag, so its values can be selected */
      draggable={canDrag && !open}
      {...dragHandlers}
      className={cn('min-w-0 rounded-control border border-line-soft bg-sub', dragged && 'opacity-50')}
    >
      <div data-testid={`mount-stack-line-${item.id}`} className="flex h-7 items-center gap-1 whitespace-nowrap px-1">
        <span
          aria-hidden="true"
          className={cn(
            'w-4 flex-none select-none text-center text-micro tabular-nums text-ink-faint',
            canDrag && 'cursor-grab',
          )}
        >
          {canDrag ? '⠿' : `${position}.`}
        </span>
        <Pressable
          data-testid={`mount-stack-open-${item.id}`}
          focus="ring"
          layout="inline"
          aria-expanded={open}
          aria-controls={open ? detailsId : undefined}
          className="min-w-0 flex-1 gap-1 self-stretch rounded-row text-caption"
          onClick={() => setOpen((value) => !value)}
        >
          <Chevron size={10} className="flex-none text-ink-faint" />
          {item.preview && (
            /* the live dot the Design values wear for a preview override */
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
            className={cn('min-w-0 flex-1 truncate', item.enabled ? 'text-ink' : 'text-ink-faint line-through')}
            title={formatStackCall(item.name, item.args)}
          >
            {item.name}
            <Summary item={item} />
          </span>
        </Pressable>
        {item.category === 'custom' && (
          <span
            data-testid={`mount-stack-custom-${item.id}`}
            title={item.sourceRef ? `Source: ${item.sourceRef}` : 'Project item'}
            className="flex-none rounded-tag bg-brand/10 px-1 py-0.5 text-micro leading-none text-brand"
          >
            Custom
          </span>
        )}
        {actions && <Actions item={item} {...actions} />}
      </div>
      {open && <Details id={detailsId} item={item} />}
    </div>
  )
}
