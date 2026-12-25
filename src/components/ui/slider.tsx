import * as React from 'react'

import { cn } from '@/lib/utils'

/* A continuous value along a track (the crop bar's zoom): a pill track filled
   up to a round thumb, with a native range input over it, so dragging, the
   arrow keys and screen readers work as for any slider. `value` is a share of
   the track, 0 to 1; the caller maps it to its own scale and says what the
   value reads as through `valueText`. Its keys are kept from the page around
   it, which would otherwise take the arrows. */

const THUMB = 14

function Slider({
  value,
  onValueChange,
  label,
  valueText,
  disabled = false,
  className,
}: {
  /** a share of the track, 0 to 1 */
  value: number
  onValueChange: (value: number) => void
  /** names the slider for assistive tech */
  label: string
  /** what the value reads as ("150%") */
  valueText?: string
  disabled?: boolean
  className?: string
}) {
  const share = Math.min(1, Math.max(0, value))
  /* the thumb's centre: the track less half a thumb at each end */
  const at = `calc(${THUMB / 2}px + (100% - ${THUMB}px) * ${share})`
  return (
    <div
      data-slot="slider"
      className={cn('relative h-6 w-32 flex-none', disabled && 'opacity-45', className)}
      title={valueText}
    >
      <span aria-hidden className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-paper-deep" />
      <span
        aria-hidden
        className="absolute top-1/2 left-0 h-1.5 -translate-y-1/2 rounded-full bg-ink-faint"
        style={{ width: at }}
      />
      <span
        aria-hidden
        className="absolute top-1/2 rounded-full bg-white shadow-[0_0_0_1px_rgba(0,0,0,.12),0_1px_3px_rgba(0,0,0,.3)] peer-focus-visible:ring-2 peer-focus-visible:ring-brand"
        style={{ width: THUMB, height: THUMB, left: at, transform: 'translate(-50%, -50%)' }}
      />
      <input
        type="range"
        min={0}
        max={1}
        step={0.001}
        value={share}
        aria-label={label}
        aria-valuetext={valueText}
        disabled={disabled}
        className="peer absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
        onChange={(e) => onValueChange(Number(e.target.value))}
        onKeyDown={(e) => e.stopPropagation()}
      />
    </div>
  )
}

export { Slider }
