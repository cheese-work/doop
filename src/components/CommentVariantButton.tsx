import type { ElementComment } from '../../shared/types'
import { commentMountViewLabel } from '../lib/commentMountView'
import { Pressable } from './ui/pressable'

export function CommentVariantButton({
  comment,
  onOpen,
}: {
  comment: ElementComment
  onOpen?: (view: string) => void
}) {
  const view = comment.mountView
  if (!view) return null
  const label = commentMountViewLabel(view)
  if (!onOpen) return <span className="text-caption text-ink-soft">{label}</span>
  return (
    <Pressable
      layout="inline"
      focus="ring"
      aria-label={`Open ${label}`}
      className="mt-1 rounded-tag bg-sub px-1.5 py-0.5 text-left text-caption text-ink hover:underline"
      onClick={(event) => {
        event.stopPropagation()
        onOpen(view)
      }}
    >
      {label}
    </Pressable>
  )
}
