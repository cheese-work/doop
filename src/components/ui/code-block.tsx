import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'

import { CheckIcon } from './icons'

/* A copyable command. `density="rail"` is the squeezed form for the narrow
   dashboard rail, where the command is clipped to one line and the copy button
   does the work — previously an ancestor selector reaching in from the page. */
const codeBlockVariants = cva('relative rounded-[10px] bg-code font-mono text-code-ink', {
  variants: {
    density: {
      default: 'py-[13px] pl-3.5 pr-16 text-xs leading-[1.55] whitespace-pre-wrap break-all',
      rail: 'overflow-hidden text-ellipsis whitespace-nowrap py-2 pl-[9px] pr-[46px] text-[10.5px] leading-[1.55]',
    },
  },
  defaultVariants: { density: 'default' },
})

const COPIED_MS = 1500

/* Copies `text` and shows the check for COPIED_MS. A new copy restarts the
   timer, and once the block unmounts neither the timer nor a clipboard write
   still in flight touches state: a late update would reach React after the
   page (or a test's DOM) is gone. */
function useCopied(): [copied: boolean, copy: (text: string) => void] {
  const [copied, setCopied] = React.useState(false)
  const live = React.useRef({ mounted: false, timer: 0 })
  React.useEffect(() => {
    const state = live.current
    state.mounted = true
    return () => {
      state.mounted = false
      window.clearTimeout(state.timer)
    }
  }, [])
  const copy = (text: string) => {
    navigator.clipboard.writeText(text).then(() => {
      const state = live.current
      if (!state.mounted) return
      setCopied(true)
      window.clearTimeout(state.timer)
      state.timer = window.setTimeout(() => setCopied(false), COPIED_MS)
    }, console.error)
  }
  return [copied, copy]
}

function CodeBlock({
  text,
  density,
  className,
  ...props
}: Omit<React.ComponentProps<'div'>, 'children'> & VariantProps<typeof codeBlockVariants> & { text: string }) {
  const [copied, copy] = useCopied()
  const t = useT()
  return (
    <div data-slot="code-block" className={cn(codeBlockVariants({ density, className }))} {...props}>
      {text}
      <button
        type="button"
        aria-label={copied ? t('common.copied') : t('common.copy')}
        className={cn(
          'absolute rounded-[6px] bg-white/[0.08] px-2 py-1 text-caption/3.5 text-code-ink transition-colors hover:bg-white/[0.18]',
          density === 'rail' ? 'right-[5px] top-[5px]' : 'right-2 top-2',
        )}
        onClick={() => copy(text)}
      >
        {copied ? <CheckIcon size={12} /> : t('ui.copyCode')}
      </button>
    </div>
  )
}

export { CodeBlock, codeBlockVariants, useCopied }
