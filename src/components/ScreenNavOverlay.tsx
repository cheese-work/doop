import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { screenStacks, variantName } from '../../shared/screenNav'
import { usePageCanvas } from '../lib/pages'
import { usePaper } from '../lib/paper'
import { useStore } from '../lib/store'
import { cn } from '../lib/utils'
import { ScreenNavFit, ScreenNavPicture } from './ScreenNavFit'
import { Pressable } from './ui/pressable'

const control = 'min-h-11 shrink-0 rounded-pill px-3 text-label font-semibold hover:bg-paper-deep'
const clearance = 'top-28 right-0 md:top-[var(--chrome-top,0px)] md:right-[var(--chrome-right,0px)]'
const picture = 'block aspect-[9/16] overflow-hidden rounded-row bg-paper-deep'
const grid =
  'grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,100px),1fr))] sm:[grid-template-columns:repeat(auto-fill,minmax(142px,1fr))]'

export function ScreenNavOverlay() {
  const canvas = usePageCanvas()
  const pageId = useStore((state) => state.activePageId)
  const frames = canvas?.frames
  const stacks = useMemo(() => screenStacks(frames ?? []), [frames])
  return stacks.length > 0 && <ScreenFlow key={`${canvas?.id}:${pageId}`} stacks={stacks} />
}

type FlowView = { level: 'overview' | 'pulled' | 'expanded' | 'fit'; stack?: string; frame?: string }

function ScreenFlow({ stacks }: { stacks: ReturnType<typeof screenStacks> }) {
  const paper = usePaper()
  const canvasHasFocus = useStore((state) => state.selectedIds.length > 0 || state.threadRequest !== null)
  const [shown, setShown] = useState(true)
  const [view, setView] = useState<FlowView>({ level: 'overview' })
  const [trail, setTrail] = useState<FlowView[]>([])
  // Reveal the canvas when a frame is selected or a comment thread is opened.
  if (canvasHasFocus && shown) setShown(false)

  const backButton = useRef<HTMLButtonElement>(null)
  const selectedButton = useRef<HTMLButtonElement>(null)
  const selectedVariant = useRef<HTMLButtonElement>(null)
  const focusedFrame = useRef<string>()
  const scrollArea = useRef<HTMLDivElement>(null)
  const active = view.level === 'overview' ? undefined : stacks.find((stack) => stack.name === view.stack)
  const variants = view.level === 'expanded' ? active?.variants : undefined
  const fit = view.level === 'fit' ? active?.variants.find(({ frame }) => frame.id === view.frame)?.frame : undefined
  const stableFitFrames = useMemo(() => active?.variants.map(({ frame }) => frame) ?? [], [active])
  const frames = useMemo(() => stacks.flatMap((stack) => stack.variants.map(({ frame }) => frame)), [stacks])

  useLayoutEffect(() => {
    if (!view.stack || view.level === 'fit') return
    if (scrollArea.current) scrollArea.current.scrollTop = 0
    if (variants) (selectedVariant.current ?? backButton.current)?.focus()
    else selectedButton.current?.focus()
  }, [view, variants])

  function overview() {
    setTrail([])
    setView({ level: 'overview', stack: view.stack })
    if (scrollArea.current) scrollArea.current.scrollTop = 0
  }

  function back() {
    if (view.level === 'fit') {
      const previous = trail.at(-1)
      setTrail(trail.slice(0, -1))
      setView(previous ?? { ...view, level: 'expanded', frame: focusedFrame.current })
    } else if (variants) setView({ level: 'pulled', stack: view.stack })
    else overview()
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape' && active) {
      event.preventDefault()
      back()
    }
    event.stopPropagation()
  }

  if (!shown)
    return (
      <Pressable
        layout="inline"
        className={cn(control, clearance, 'absolute z-[8] mt-2 mr-3 bg-surface shadow-ring')}
        onClick={() => {
          useStore.getState().select(null)
          setView({ level: 'overview' })
          setShown(true)
        }}
      >
        Screen flow
      </Pressable>
    )

  const ordered = active
    ? [
        active,
        ...stacks.filter((stack) => active.destinations.has(stack.name)),
        ...stacks.filter((stack) => stack !== active && !active.destinations.has(stack.name)),
      ]
    : stacks

  return (
    <section
      aria-label="Screen flow"
      className={cn(
        clearance,
        paper.background && (paper.tone === 'dark' ? 'dark text-white' : 'text-black'),
        'absolute bottom-[calc(5.5rem+env(safe-area-inset-bottom))] left-0 z-[8] flex min-h-0 flex-col bg-paper px-4 pt-2 md:bottom-0 md:left-[calc(var(--rail-left,14px)+46px)]',
      )}
      style={paper.background ? { backgroundColor: paper.background } : undefined}
      onKeyDown={onKeyDown}
      data-screen-nav=""
    >
      <header className="flex shrink-0 flex-wrap items-center gap-x-2">
        <h2 className="mr-auto font-semibold">{variants || fit ? active?.name : 'Screen flow'}</h2>
        {active && (
          <Pressable ref={backButton} layout="inline" className={control} onClick={back}>
            Back
          </Pressable>
        )}
        <Pressable layout="inline" className={control} data-nav-overview="" onClick={overview}>
          Overview
        </Pressable>
        <Pressable
          layout="inline"
          className={control}
          onClick={() => {
            overview()
            setShown(false)
          }}
        >
          Canvas
        </Pressable>
      </header>
      {fit && active && (
        <ScreenNavFit
          key={fit.id}
          variants={stableFitFrames}
          start={fit}
          frames={frames}
          onActiveFrame={(id) => {
            focusedFrame.current = id
          }}
          onBranch={(target, from) => {
            const next = stacks.find((stack) => stack.variants.some(({ frame }) => frame.id === target.id))
            if (!next) return
            setTrail([...trail, { ...view, frame: from.id }])
            setView({ level: 'fit', stack: next.name, frame: target.id })
          }}
        />
      )}
      <div ref={scrollArea} hidden={!!fit} className="min-h-0 flex-1 overflow-auto overscroll-contain px-1 py-3">
        {fit ? null : variants ? (
          <div
            className="mx-auto grid max-w-5xl gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr))] md:[grid-template-columns:repeat(auto-fit,minmax(218px,1fr))] motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95 motion-safe:duration-500"
            data-nav-variants=""
          >
            {variants.map(({ frame }) => {
              const name = variantName(frame)
              const suffix = name.startsWith(`${active?.name}, `) ? name.slice(active!.name.length + 2) : name
              return (
                <Pressable
                  key={frame.id}
                  ref={view.frame === frame.id ? selectedVariant : undefined}
                  className="mx-auto w-full max-w-80 self-start rounded-card"
                  data-nav-variant={frame.id}
                  onClick={() => setView({ ...view, level: 'fit', frame: frame.id })}
                >
                  <span className={picture}>
                    <ScreenNavPicture frame={frame} />
                  </span>
                  <span className="mt-2 block text-label capitalize">{suffix}</span>
                </Pressable>
              )
            })}
          </div>
        ) : (
          <div className={grid}>
            {ordered.map(({ name, variants }) => {
              const current = name === active?.name
              const near = active?.destinations.has(name)
              const cover = variants.find(({ frame }) => variantName(frame) === name) ?? variants[0]!
              return (
                <Pressable
                  key={name}
                  ref={name === view.stack ? selectedButton : undefined}
                  aria-pressed={current}
                  className={cn(
                    'min-h-11 min-w-0 self-start rounded-card p-2 hover:bg-paper-deep',
                    current && 'bg-paper-deep ring-2 ring-brand',
                    near &&
                      'bg-paper-deep motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95 motion-safe:duration-300',
                  )}
                  onClick={() => setView({ level: current ? 'expanded' : 'pulled', stack: name })}
                  data-nav-stack={name}
                >
                  <span className={cn(picture, variants.length > 1 && 'shadow-[3px_4px_0_var(--paper-deep)]')}>
                    <ScreenNavPicture frame={cover.frame} />
                  </span>
                  <span className="mt-2 block break-words text-label font-semibold">{name}</span>
                  {variants.length > 1 && (
                    <span className="block text-label text-ink-faint">{variants.length} variants</span>
                  )}
                </Pressable>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}
