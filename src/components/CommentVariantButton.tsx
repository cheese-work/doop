import type { ElementComment } from '../../shared/types'
import { commentMountViewLabel } from '../lib/commentMountView'
import { Pressable } from './ui/pressable'

export function CommentVariantButton({
  comment,
  onOpen,
  sourceLabel,
}: {
  comment: ElementComment
  onOpen?: (view: string) => void
  sourceLabel?: string
}) {
  const view = comment.mountView
  const variantLabel = view && commentMountViewLabel(view)
  const label = [sourceLabel, variantLabel].filter(Boolean).join(' · ')
  if (!label) return null
  if (!view || !onOpen) return <p className="mt-1 break-words text-caption text-ink-soft">{label}</p>
  return (
    <Pressable
      layout="inline"
      focus="ring"
      aria-label={`Open ${variantLabel}`}
      className="mt-1 rounded-tag bg-sub px-1.5 py-0.5 break-words text-left text-caption text-ink hover:underline"
      onClick={(event) => {
        event.stopPropagation()
        onOpen(view)
      }}
    >
      {label}
    </Pressable>
  )
}
