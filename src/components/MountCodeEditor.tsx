import { useEffect, useMemo, useRef, type CSSProperties } from 'react'
import { MAX_HIGHLIGHT_CHARS, isKotlinLanguage, tokenizeKotlin } from '../lib/codeSyntax'
import { cn } from '@/lib/utils'
import { Textarea } from './ui/textarea'

const LINE_HEIGHT = 16
const PAD_Y = 6
const TEXT_STYLE: CSSProperties = {
  fontSize: 11,
  lineHeight: `${LINE_HEIGHT}px`,
  padding: `${PAD_Y}px 8px`,
  whiteSpace: 'pre',
  tabSize: 2,
  fontVariantLigatures: 'none',
}

export interface MountCodeEditorProps {
  value: string
  language: string
  filePath: string
  readOnly: boolean
  activeLine: number | null
  activeEnd: number | null
  scrollToLine: number | null
  scrollKey: string
  onChange: (value: string) => void
  onCursorLine: (line: number) => void
  onEscape: () => void
}

/** Isolated source renderer: synced line gutter, RC-59 range band, safe Kotlin syntax backdrop, and native textarea. */
export function MountCodeEditor(props: MountCodeEditorProps) {
  const { value, language, filePath, readOnly, activeLine, activeEnd, scrollToLine, scrollKey } = props
  const area = useRef<HTMLTextAreaElement>(null)
  const gutterInner = useRef<HTMLDivElement>(null)
  const highlightTrack = useRef<HTMLDivElement>(null)
  const codeLayer = useRef<HTMLPreElement>(null)
  const tokens = useMemo(
    () => (isKotlinLanguage(language, filePath) && value.length <= MAX_HIGHLIGHT_CHARS ? tokenizeKotlin(value) : null),
    [language, filePath, value],
  )
  const lineCount = Math.max(1, value.split('\n').length)

  const syncScroll = (top: number, left: number) => {
    const vShift = `translateY(${-top}px)`
    if (gutterInner.current) gutterInner.current.style.transform = vShift
    if (highlightTrack.current) highlightTrack.current.style.transform = vShift
    if (codeLayer.current) codeLayer.current.style.transform = `translate(${-left}px, ${-top}px)`
  }
  useEffect(() => {
    if (!scrollToLine || !area.current) return
    area.current.scrollTop = Math.max(0, (scrollToLine - 3) * LINE_HEIGHT)
    syncScroll(area.current.scrollTop, area.current.scrollLeft)
  }, [scrollToLine, scrollKey])
  useEffect(() => {
    if (tokens && area.current) syncScroll(area.current.scrollTop, area.current.scrollLeft)
  }, [tokens])
  const syncCursor = (el: HTMLTextAreaElement) =>
    props.onCursorLine(el.value.slice(0, el.selectionStart ?? 0).split('\n').length)

  return (
    <div className="relative flex min-h-[380px] flex-1 overflow-hidden rounded-control border border-line-soft bg-sub">
      <div
        data-testid="mount-source-gutter"
        aria-hidden="true"
        className="flex-none select-none overflow-hidden border-r border-line-soft bg-paper-deep/50 text-right font-mono text-caption text-ink-faint"
      >
        <div ref={gutterInner} style={{ padding: `${PAD_Y}px 6px`, lineHeight: `${LINE_HEIGHT}px` }}>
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
                top: PAD_Y + (activeLine - 1) * LINE_HEIGHT,
                height: (activeEnd - activeLine + 1) * LINE_HEIGHT,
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
            style={TEXT_STYLE}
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
          data-language={language}
          data-syntax={tokens ? 'kotlin' : 'plain'}
          spellCheck={false}
          wrap="off"
          readOnly={readOnly}
          value={value}
          onChange={(e) => {
            props.onChange(e.target.value)
            syncCursor(e.currentTarget)
          }}
          onClick={(e) => syncCursor(e.currentTarget)}
          onKeyUp={(e) => syncCursor(e.currentTarget)}
          onSelect={(e) => syncCursor(e.currentTarget)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            e.stopPropagation()
            props.onEscape()
          }}
          onScroll={(e) => syncScroll(e.currentTarget.scrollTop, e.currentTarget.scrollLeft)}
          className={cn(
            'absolute inset-0 block h-full w-full resize-none font-mono text-caption md:text-caption',
            tokens && 'selection:bg-brand/25 selection:text-transparent',
          )}
          style={tokens ? { ...TEXT_STYLE, color: 'transparent', caretColor: 'var(--ink)' } : TEXT_STYLE}
        />
      </div>
    </div>
  )
}
