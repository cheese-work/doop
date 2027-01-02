import { screenBranches } from '../../shared/screenNav'
import type { Frame } from '../../shared/types'
import { Pressable } from './ui/pressable'

export function ScreenNavTaps({
  frame,
  frames,
  onBranch,
}: {
  frame: Frame
  frames: readonly Frame[]
  onBranch: (id: string) => void
}) {
  return screenBranches(frame, frames).map(({ key, name, target, area }, index) => {
    if (!area) return null
    const [left, top, right, bottom] = area
    return (
      <Pressable
        key={key}
        aria-label={name}
        data-screen-flow-tap=""
        className="absolute z-[2] grid min-h-11 min-w-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-row border border-brand bg-paper/15 hover:bg-paper/65"
        style={{
          left: `clamp(22px, ${((left + right) / 786) * 100}%, calc(100% - 22px))`,
          top: `clamp(22px, ${((top + bottom) / 1704) * 100}%, calc(100% - 22px))`,
          width: `${((right - left) / 393) * 100}%`,
          height: `${((bottom - top) / 852) * 100}%`,
        }}
        onClick={(event) => {
          event.stopPropagation()
          onBranch(target.id)
        }}
      >
        <span aria-hidden="true" className="grid size-5 place-items-center rounded-pill bg-brand text-label text-white">
          {index + 1}
        </span>
      </Pressable>
    )
  })
}
