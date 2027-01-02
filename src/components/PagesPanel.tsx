import { findBranchPage, frameMountSource, pageMount, pageMountLabel, samePageMount } from '../../shared/mountPages'
import { insertMountedScreens } from '../lib/mountedScreens'
import { historicalBranchLabel, useBranchHistory } from './BranchHistory'
import { AddMountPage, usePageMounts } from './AddMountPage'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { nanoid } from 'nanoid'
import { ARCHIVE_PAGE_ID, MAX_PAGE_NAME, canvasPages, pageFrames, pageOrder } from '../../shared/pages'
import type { CanvasPageInfo, PageMount } from '../../shared/types'
import { canEditOpenCanvas, useStore } from '../lib/store'
import {
  changePageState,
  duplicatePage,
  moveFramesToPage,
  reloadPages,
  savePages,
  type PageStateOutcome,
} from '../lib/pageEdits'
import { copyPageLink } from '../lib/pageUrl'
import { api, ApiError } from '../lib/api'
import { Button } from './ui/button'
import {
  ArchiveIcon,
  BookOpenIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PageIcon,
  PlusIcon,
  WorkflowIcon,
} from './ui/icons'
import { Input } from './ui/input'
import { Pressable } from './ui/pressable'
import { cn } from '../lib/utils'
import {
  clampPagesPx,
  LAYERS_EXTRA_EVENT,
  layersExtraPx,
  pagesHeightCss,
  pagesMaxPx,
  pagesMinPx,
  pagesPctOf,
  pagesPxAfterKey,
  usePagesPct,
} from '../lib/pagesSplit'
import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem } from './ui/context-menu'
import { PanelState } from './PanelState'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { useT } from '@/lib/i18n'

/** The small grey sub-heading over a section of the Layers panel, shared with
 *  its "Layers" row: the two must read as one family (a browser test checks
 *  their typography). */
export const sectionHeading = 'text-caption font-normal text-ink-faint'
export const sectionBtn = 'size-5 rounded-tag text-ink-faint hover:bg-paper-deep hover:text-ink'

/** A page the work goes on in: not the ledger, not Finished, not the Archive. */
const isOpenPage = (page: CanvasPageInfo) => !page.ledger && !page.finished && page.id !== ARCHIVE_PAGE_ID

type StateChange = 'ledger' | 'finish' | 'restore'
/** A ledger or Finished change that did not settle, kept for the panel's error row. */
type StateFailure = { outcome: PageStateOutcome; action: string; retry: () => void }

export function PagesPanel({ canvasId }: { canvasId: string }) {
  const [pagesPct, setPagesPct] = usePagesPct(canvasId)
  const canvas = useStore((s) => s.canvas)
  const activePageId = useStore((s) => s.activePageId)
  const selectedIds = useStore((s) => s.selectedIds)
  /* view and comment links switch pages; they add, rename and move none */
  const readOnly = useStore((s) => !canEditOpenCanvas(s))
  /* disconnected: reading keeps working, every page write pauses */
  const connected = useStore((s) => s.connected)
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)
  const addButton = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const hasMounts = !!canvas && (canvas.pages?.some((page) => page.mount) || canvas.frames.some(frameMountSource))
  const branchHistory = useBranchHistory()
  const mounts = usePageMounts(canvasId, connected && !!canvas, hasMounts)
  const [finishedOpen, setFinishedOpen] = useState(false)
  const [failure, setFailure] = useState<StateFailure | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [name, setName] = useState('')
  /* set once Enter, Esc or a blur has settled the rename, so the blur that
     follows (the field unmounting, or being disabled while it saves) does
     not settle it a second time */
  const renameSettled = useRef(false)
  const renameInput = useRef<HTMLInputElement>(null)
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve())
  const [drag, setDrag] = useState<{ id: string; targetId: string | null; after: boolean } | null>(null)
  const didDrag = useRef(false)
  const stopDrag = useRef<(() => void) | null>(null)
  useEffect(() => () => stopDrag.current?.(), [])
  const t = useT()
  if (!canvas) {
    return (
      <div className="flex flex-none flex-col">
        <div className={cn('mt-1.5 flex h-6 flex-none items-center pl-3.5', sectionHeading)}>
          <span data-slot="page-section-heading" className={sectionHeading}>
            {t('panels.pagesTitle')}
          </span>
        </div>
        <div className="px-3.5 pb-2">
          <PanelState status="loading" loadingLabel={t('panels.pagesLoading')} />
        </div>
      </div>
    )
  }
  const pages = pageOrder(canvasPages(canvas))
  const finishedPages = pages.filter((page) => page.finished)
  const archivePage = pages.find((page) => page.id === ARCHIVE_PAGE_ID)
  const listedPages = pages.filter((page) => !page.finished && page.id !== ARCHIVE_PAGE_ID)
  const canWrite = !readOnly && connected
  /* the Archive row shows how many frames it holds */
  const archivedCount = canvas.frames.filter((f) => f.pageId === ARCHIVE_PAGE_ID).length
  const movableIds = canvas.frames.filter((f) => selectedIds.includes(f.id) && !f.locked).map((f) => f.id)
  /* the picker is there to move the selection somewhere else, so it needs a second page; it stays in place,
     disabled, while nothing is picked */
  const showMovePicker = canWrite && pages.length > 1
  const minPx = pagesMinPx(showMovePicker)

  async function moveSelection(pageId: string) {
    if (!canvas || busy || !movableIds.length) return
    setBusy(true)
    try {
      await moveFramesToPage(canvas, movableIds, pageId)
    } catch {
      if (useStore.getState().canvas?.id === canvas.id) useStore.getState().pushNotice(t('panels.pagesMoveFailed'))
    } finally {
      setBusy(false)
    }
  }

  /** Page-list edits run one after another, each built from the pages as the
   *  previous one left them: a rename committed by the press that starts a
   *  drag must not race the reorder that drag drops. Resolves to whether the
   *  edit saved. */
  function save(edit: (pages: CanvasPageInfo[]) => CanvasPageInfo[] | null, selectId?: string) {
    const canvasId = canvas?.id
    const task = saveQueue.current.then(async () => {
      const current = useStore.getState().canvas
      if (!current || current.id !== canvasId) return false
      const next = edit(canvasPages(current))
      if (!next) return false
      setBusy(true)
      try {
        await savePages(current, next, selectId)
        return true
      } catch (error) {
        if (useStore.getState().canvas?.id === canvasId) {
          useStore
            .getState()
            .pushNotice(
              error instanceof ApiError && typeof error.body.error === 'string'
                ? error.body.error
                : t('panels.pagesSaveFailed'),
            )
        }
        return false
      } finally {
        setBusy(false)
      }
    })
    saveQueue.current = task.then(() => undefined)
    return task
  }

  /** Mark or unmark the ledger, move a page to Finished, or restore it. Runs after the page-list saves
   *  in flight; a result is shown only once it is known (a lost reply re-reads the canvas first). */
  function changeState(kind: StateChange, page: CanvasPageInfo) {
    const canvasId = canvas?.id
    const flag = kind === 'ledger' ? !page.ledger : kind === 'finish'
    const action = t(
      kind === 'ledger'
        ? 'panels.pagesActionLedger'
        : kind === 'finish'
          ? 'panels.pagesActionFinish'
          : 'panels.pagesActionRestore',
    )
    const run = () => {
      const task = saveQueue.current.then(async () => {
        const current = useStore.getState().canvas
        if (!current || current.id !== canvasId || !useStore.getState().connected) return
        setBusy(true)
        setFailure(null)
        try {
          const outcome = await changePageState(
            current,
            () =>
              kind === 'ledger'
                ? api.setPageLedger(current.id, page.id, flag)
                : api.setPageFinished(current.id, page.id, flag, page.name),
            (fresh) => {
              const landed = fresh.find((p) => p.id === page.id)
              return kind === 'ledger' ? !!landed?.ledger === flag : !!landed?.finished === flag
            },
          )
          if (useStore.getState().canvas?.id !== canvasId) return
          if (outcome.kind === 'failed') {
            useStore.getState().pushNotice(outcome.message ?? t('panels.pagesStateFailed', { action }))
          } else if (outcome.kind !== 'done') setFailure({ outcome, action, retry: run })
        } finally {
          setBusy(false)
        }
      })
      saveQueue.current = task.then(() => undefined)
      return task
    }
    return run()
  }

  /** The error row's "Reload pages": re-read the canvas, then clear the row. */
  async function reload() {
    const canvasId = canvas?.id
    if (!canvasId) return
    try {
      await reloadPages(canvasId)
      setFailure(null)
    } catch {
      if (useStore.getState().canvas?.id === canvasId) useStore.getState().pushNotice(t('panels.pagesSaveFailed'))
    }
  }

  function startRename(page: CanvasPageInfo) {
    renameSettled.current = false
    setRenaming(page.id)
    setName(page.name)
  }

  /** Enter or a click elsewhere keeps the typed name, as in Figma; an empty or
   *  unchanged one just closes the field. A failed save leaves it open. */
  async function commitRename(page: CanvasPageInfo) {
    if (renameSettled.current) return
    renameSettled.current = true
    const next = name.trim()
    if (!next || next === page.name) return setRenaming(null)
    const saved = await save((current) => current.map((p) => (p.id === page.id ? { ...p, name: next } : p)))
    if (saved) setRenaming(null)
    else renameSettled.current = false
  }

  function startDrag(e: ReactPointerEvent<HTMLButtonElement>, id: string) {
    if (busy || !connected || e.button !== 0 || e.detail > 1) return
    stopDrag.current?.()
    const startY = e.clientY
    const startX = e.clientX
    const pointerId = e.pointerId
    const controller = new AbortController()
    let moving = false
    let drop: { targetId: string; after: boolean } | null = null
    const cleanup = () => {
      controller.abort()
      stopDrag.current = null
      setDrag(null)
    }
    stopDrag.current = cleanup
    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return
      if (!moving && Math.abs(event.clientY - startY) + Math.abs(event.clientX - startX) < 4) return
      moving = true
      didDrag.current = true
      event.preventDefault()
      const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-page-id]')
      const targetId = row?.dataset.pageId
      drop = null
      if (targetId && row && targetId !== id) {
        const box = row.getBoundingClientRect()
        const after = event.clientY >= box.y + box.height / 2
        const latest = useStore.getState().canvas
        const target = latest && canvasPages(latest).find((page) => page.id === targetId)
        /* the ledger stays first and Finished and Archive stay below: a page
           drops among the open pages, or just under the ledger, nowhere else */
        if (target && (isOpenPage(target) || (target.ledger && after))) drop = { targetId, after }
      }
      setDrag({ id, targetId: drop?.targetId ?? null, after: drop?.after ?? false })
    }
    window.addEventListener('pointermove', move, { signal: controller.signal, passive: false })
    window.addEventListener(
      'pointerup',
      (event) => {
        if (event.pointerId !== pointerId) return
        cleanup()
        if (!moving || !drop) return
        const { targetId, after } = drop
        void save((current) => {
          const page = current.find((p) => p.id === id)
          const next = current.filter((p) => p.id !== id)
          const target = next.findIndex((p) => p.id === targetId)
          if (!page || target < 0) return null
          next.splice(target + (after ? 1 : 0), 0, page)
          return next
        })
      },
      { signal: controller.signal },
    )
    window.addEventListener('pointercancel', cleanup, { signal: controller.signal })
  }

  function duplicate(pageId: string) {
    const canvasId = canvas?.id
    const task = saveQueue.current.then(async () => {
      const current = useStore.getState().canvas
      if (!current || current.id !== canvasId) return
      setBusy(true)
      try {
        await duplicatePage(current, pageId)
      } catch (error) {
        if (useStore.getState().canvas?.id !== canvasId) return
        useStore
          .getState()
          .pushNotice(
            error instanceof ApiError && typeof error.body.error === 'string'
              ? error.body.error
              : t('panels.pagesDuplicateFailed'),
          )
      } finally {
        setBusy(false)
      }
    })
    saveQueue.current = task
    return task
  }

  const isMountCanvas = mounts.bound || hasMounts
  const addBlank = () => {
    const id = nanoid(10)
    return save((current) => [...current, { id, name: `Page ${current.length + 1}` }], id)
  }
  function closeAdd(id?: string) {
    setAdding(false)
    requestAnimationFrame(() => {
      const row = id && panel.current?.querySelector<HTMLButtonElement>(`[data-page-id="${CSS.escape(id)}"] button`)
      if (row) row.focus()
      else addButton.current?.focus()
    })
  }

  async function addMount(mount: PageMount, name: string) {
    const state = useStore.getState()
    if (!state.canvas || state.canvas.id !== canvasId) return false
    const existing = mount.kind === 'branch' ? findBranchPage(state.canvas, mount) : undefined
    const id = existing?.id ?? nanoid(10)
    if (existing) {
      state.setActivePage(id)
      closeAdd(id)
      return true
    }
    if (!(await save((current) => [...current, { id, name: name.slice(0, MAX_PAGE_NAME), mount }], id))) return false
    const now = useStore.getState()
    if (now.canvas?.id === canvasId && now.activePageId === id && mount.kind === 'branch') {
      const build = mounts.choices.find((choice) => samePageMount(choice.source, mount))?.build
      if (build) {
        const created = await insertMountedScreens(canvasId, build, build.screens, undefined, id)
        if (created.length < Math.max(build.screens.length, 1))
          now.pushNotice('Some screens could not be added. Use Insert Mounted Screen to add them.')
      }
    }
    closeAdd(id)
    return true
  }

  const addPage = (
    <Button
      variant="bare"
      size="icon-sm"
      className={sectionBtn}
      aria-label={t('panels.pagesAdd')}
      disabled={busy || !canWrite}
      ref={addButton}
      aria-expanded={isMountCanvas ? adding : undefined}
      onClick={() => {
        if (!isMountCanvas) void addBlank()
        else if (adding) closeAdd()
        else setAdding(true)
      }}
    >
      <PlusIcon className="size-3.5" />
    </Button>
  )

  const ledgerTag = (
    <span className="flex flex-none items-center gap-1 rounded-tag bg-paper-deep px-1.5 py-px text-micro text-ink-soft">
      <BookOpenIcon className="size-3" />
      {t('panels.pagesLedgerTag')}
    </span>
  )

  const row = (page: CanvasPageInfo) => {
    const source = pageMount(canvas, page)
    const choice = source && mounts.choices.find((entry) => samePageMount(entry.source, source))
    const historical = branchHistory[page.id]
    const status = historical ? historicalBranchLabel[historical] : choice && !choice.build ? 'No build' : undefined
    const finished = !!page.finished
    const draggable = isOpenPage(page)
    const notOpenable = page.id === ARCHIVE_PAGE_ID
    return (
      <ContextMenu key={page.id}>
        <ContextMenuTrigger asChild>
          <div
            data-page-id={page.id}
            className={cn(
              isMountCanvas ? 'min-h-11' : 'h-[27px]',
              'group relative flex items-center gap-1 rounded-row pr-2.5 text-label text-ink-soft hover:bg-sub',
              page.id === activePageId && 'bg-paper-deep text-ink hover:bg-paper-deep',
              drag?.id === page.id && 'opacity-40',
              finished && 'pl-3.5',
            )}
          >
            {drag?.targetId === page.id && (
              <div
                className={`pointer-events-none absolute inset-x-0 h-0.5 bg-brand ${drag.after ? 'bottom-0' : 'top-0'}`}
              />
            )}
            <span
              className={cn(
                'grid size-4 flex-none place-items-center pl-2.5 pr-0 box-content text-ink-faint',
                page.id === activePageId && 'text-ink',
              )}
            >
              {page.id === ARCHIVE_PAGE_ID ? (
                <ArchiveIcon className="size-3.5" />
              ) : source?.kind === 'flow' ? (
                <WorkflowIcon className="size-3.5" />
              ) : (
                <PageIcon className="size-3.5" />
              )}
            </span>
            {renaming === page.id ? (
              <form
                className="min-w-0 flex-1"
                onSubmit={(e) => {
                  e.preventDefault()
                  void commitRename(page)
                }}
              >
                <Input
                  ref={renameInput}
                  variant="bare"
                  inputSize="auto"
                  autoFocus
                  aria-label={t('panels.pagesName')}
                  maxLength={100}
                  disabled={busy}
                  onFocus={(e) => e.target.select()}
                  className="rounded-row bg-surface px-2 py-1 text-label shadow-elevation-1-focus md:text-label"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => void commitRename(page)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Escape') return
                    renameSettled.current = true
                    setRenaming(null)
                  }}
                />
              </form>
            ) : (
              <Pressable
                className={cn(
                  'min-w-0 flex-1 touch-none select-none truncate py-1.5 pl-0.5 text-label',
                  drag ? 'cursor-grabbing' : draggable && canWrite && 'cursor-grab',
                  page.id === activePageId && 'font-medium',
                )}
                aria-current={page.id === activePageId ? 'page' : undefined}
                onPointerDown={(e) => {
                  didDrag.current = false
                  if (canWrite && draggable) startDrag(e, page.id)
                }}
                onClick={(e) => {
                  if (didDrag.current) {
                    e.preventDefault()
                    return
                  }
                  useStore.getState().setActivePage(page.id)
                }}
                onDoubleClick={() => {
                  /* a Finished page is frozen: it cannot be renamed until it is restored */
                  if (busy || !canWrite || didDrag.current || finished) return
                  startRename(page)
                }}
              >
                <span className="block truncate">{page.name}</span>
                {isMountCanvas && !page.ledger && !notOpenable && (
                  <span
                    className={cn('block text-micro text-ink-faint', historical ? 'break-words' : 'truncate')}
                    title={source && pageMountLabel(source)}
                  >
                    {[
                      source ? pageMountLabel(source) : pageFrames(canvas, page.id).length ? 'Branch unknown' : '',
                      status,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
              </Pressable>
            )}
            {page.id === ARCHIVE_PAGE_ID && (
              <span
                data-testid="archive-count"
                aria-label={t('panels.archiveTrashCount', { count: archivedCount })}
                className="flex-none font-mono text-micro text-ink-faint"
              >
                {archivedCount}
              </span>
            )}
            {page.ledger && renaming !== page.id && ledgerTag}
            {finished && canWrite && (
              <Button
                variant="bare"
                size="inline"
                className="flex-none px-1.5 py-0.5"
                disabled={busy}
                onClick={() => void changeState('restore', page)}
              >
                {t('panels.pagesRestore')}
              </Button>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent
          onCloseAutoFocus={(e) => {
            if (renaming !== page.id) return
            /* the menu held focus when the field mounted, so autoFocus missed it */
            e.preventDefault()
            renameInput.current?.focus()
          }}
        >
          {!readOnly && !finished && (
            <>
              <ContextMenuItem disabled={busy || !connected} onSelect={() => startRename(page)}>
                {t('panels.pagesRename')}
              </ContextMenuItem>
              <ContextMenuItem
                disabled={busy || !connected || pages.length >= 100}
                onSelect={() => void duplicate(page.id)}
              >
                {t('panels.pagesDuplicate')}
              </ContextMenuItem>
            </>
          )}
          {/* the one entry a viewer has too: a link changes nothing */}
          <ContextMenuItem onSelect={() => void copyPageLink(canvas.id, page.id)}>
            {t('panels.pagesCopyLink')}
          </ContextMenuItem>
          {!readOnly && finished && (
            <ContextMenuItem disabled={busy || !connected} onSelect={() => void changeState('restore', page)}>
              {t('panels.pagesRestore')}
            </ContextMenuItem>
          )}
          {!readOnly && !finished && !notOpenable && (
            <>
              <ContextMenuItem disabled={busy || !connected} onSelect={() => void changeState('ledger', page)}>
                {page.ledger ? t('panels.pagesLedgerOn') : t('panels.pagesLedgerOff')}
              </ContextMenuItem>
              <ContextMenuItem
                disabled={busy || !connected || !!page.ledger}
                onSelect={() => void changeState('finish', page)}
              >
                {t('panels.pagesMoveFinished')}
                {page.ledger && (
                  <span className="ml-auto text-caption text-ink-faint">{t('panels.pagesNotForLedger')}</span>
                )}
              </ContextMenuItem>
            </>
          )}
          {!readOnly && !finished && (
            <ContextMenuItem
              tone="danger"
              disabled={busy || !connected || pages.length === 1 || !!page.ledger}
              onSelect={() =>
                void save((current) => (current.length > 1 ? current.filter((p) => p.id !== page.id) : null))
              }
            >
              {t('panels.pagesDelete')}
              {page.ledger && (
                <span className="ml-auto text-caption text-ink-faint">{t('panels.pagesLedgerKept')}</span>
              )}
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      </ContextMenu>
    )
  }

  const finishedGroup = finishedPages.length > 0 && (
    <>
      <button
        className="flex h-[27px] w-full items-center gap-1 rounded-[7px] pr-2.5 pl-2.5 text-left text-[12px] text-ink-soft hover:bg-sub"
        aria-expanded={finishedOpen}
        onClick={() => setFinishedOpen((open) => !open)}
      >
        {finishedOpen ? <ChevronDownIcon className="size-3.5" /> : <ChevronRightIcon className="size-3.5" />}
        <span className="min-w-0 flex-1 truncate">{t('panels.pagesFinishedGroup')}</span>
        <span className="font-mono text-micro text-ink-faint">{finishedPages.length}</span>
      </button>
      {finishedOpen && (
        <>
          {finishedPages.map(row)}
          <span className="block px-3.5 py-1 text-caption text-ink-faint">{t('panels.pagesFinishedHint')}</span>
        </>
      )}
    </>
  )

  const list = (
    <>
      {listedPages.map(row)}
      {finishedGroup}
      {archivePage && row(archivePage)}
    </>
  )

  const failureText = failure
    ? failure.outcome.kind === 'changed'
      ? t('panels.pagesChanged', { action: failure.action })
      : failure.outcome.kind === 'busy'
        ? t('panels.pagesBusy')
        : failure.outcome.kind === 'lost'
          ? t('panels.pagesLost', { action: failure.action })
          : t('panels.pagesLostUnknown', { action: failure.action })
    : undefined
  const reloads = failure?.outcome.kind === 'changed' || failure?.outcome.kind === 'unknown'

  return (
    <div
      ref={panel}
      data-slot="pages-panel"
      className="relative flex flex-none flex-col border-b border-line-soft"
      style={
        pagesPct === null ? { maxHeight: pagesHeightCss(100, minPx) } : { height: pagesHeightCss(pagesPct, minPx) }
      }
    >
      <div className={cn('mt-1.5 flex h-6 flex-none items-center justify-between pr-2.5 pl-3.5', sectionHeading)}>
        <span data-slot="page-section-heading" className={sectionHeading}>
          {t('panels.pagesTitle')}
        </span>
        {!readOnly && addPage}
      </div>
      {(failure || !connected) && (
        <div className="px-3.5 pb-2">
          <PanelState
            status={failure ? 'error' : 'ready'}
            offline={t('panels.pagesOffline')}
            error={failureText}
            onRetry={failure ? (reloads ? () => void reload() : () => failure.retry()) : undefined}
            retryLabel={reloads ? t('panels.pagesReload') : undefined}
          />
        </div>
      )}
      <div className={cn('min-h-0 overflow-y-auto px-2 pb-1', pagesPct === null && 'max-h-[30vh]')}>
        {adding ? (
          <AddMountPage
            mounts={mounts}
            connected={connected}
            onCancel={() => closeAdd()}
            onBlank={async () => {
              const ok = await addBlank()
              if (ok) closeAdd(useStore.getState().activePageId ?? undefined)
              return ok
            }}
            onCreate={addMount}
          />
        ) : (
          list
        )}
      </div>
      {showMovePicker && (
        /* always in its place, disabled until something is picked: appearing on a pick moved the frame tree under the
           pointer, so the second click of a double-click landed on another row.
           The canvas shortcuts listen on window: ⌫ would delete the frames
           being moved and typed letters would switch tools, so the picker's
           keys stop here; React bubbles the portalled list's keys through this
           div too, before the native event reaches window */
        <div className="flex-none px-2 pb-2" onKeyDown={(e) => e.stopPropagation()}>
          <Select value="" disabled={busy || !movableIds.length} onValueChange={(id) => void moveSelection(id)}>
            <SelectTrigger size="sm" className="w-full" aria-label={t('panels.pagesMoveSelection')}>
              <SelectValue placeholder={t('panels.pagesMoveSelectionPlaceholder')} />
            </SelectTrigger>
            <SelectContent>
              {pages
                .filter((page) => page.id !== activePageId && !page.finished)
                .map((page) => (
                  <SelectItem key={page.id} value={page.id}>
                    {page.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <PagesSplitHandle minPx={minPx} onChange={setPagesPct} />
    </div>
  )
}

/** The Pages section's bottom edge: dragged, or moved with the arrow keys, Home and End. Each step measures the
 *  section and its rail again, so it starts from what is on screen. The separator's value and range are those
 *  measures too: the section also changes height when its content or the window does, not only on a drag. The
 *  browser releases the pointer's capture when the drag ends, which resets the drag. */
function PagesSplitHandle({ minPx, onChange }: { minPx: number; onChange: (pct: number) => void }) {
  const t = useT()
  const handle = useRef<HTMLDivElement>(null)
  const drag = useRef<{ y: number; pagesPx: number; railPx: number; extraPx: number } | null>(null)
  const [sizes, setSizes] = useState({ pagesPx: 0, railPx: 0, extraPx: 0 })
  useEffect(() => {
    const el = handle.current
    if (!el) return
    const measure = () => {
      const next = measurePages(el)
      setSizes((prev) =>
        prev.pagesPx === next.pagesPx && prev.railPx === next.railPx && prev.extraPx === next.extraPx ? prev : next,
      )
    }
    const rail = el.closest<HTMLElement>('[data-slot="panel"]')
    const observer = new ResizeObserver(measure)
    observer.observe(el.closest('[data-slot="pages-panel"]')!)
    observer.observe(rail!)
    /* fork: the Archive and Trash reserve can change with the Pages section standing still */
    rail?.addEventListener(LAYERS_EXTRA_EVENT, measure)
    return () => {
      observer.disconnect()
      rail?.removeEventListener(LAYERS_EXTRA_EVENT, measure)
    }
  }, [])
  return (
    <div
      ref={handle}
      role="separator"
      tabIndex={0}
      aria-orientation="horizontal"
      aria-label={t('panels.pagesResize')}
      aria-valuemin={minPx}
      aria-valuemax={pagesMaxPx(sizes.railPx, minPx, sizes.extraPx)}
      aria-valuenow={Math.round(sizes.pagesPx)}
      data-slot="pages-split"
      className="absolute inset-x-2 top-full h-1.5 cursor-row-resize touch-none rounded-full focus-visible:bg-ink/20 focus-visible:outline-none"
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.stopPropagation()
        drag.current = { y: e.clientY, ...measurePages(e.currentTarget) }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        const start = drag.current
        if (!start) return
        e.stopPropagation()
        const px = clampPagesPx(start.pagesPx + e.clientY - start.y, start.railPx, minPx, start.extraPx)
        onChange(pagesPctOf(px, start.railPx))
      }}
      onLostPointerCapture={() => {
        drag.current = null
      }}
      onKeyDown={(e) => {
        const { pagesPx, railPx, extraPx } = measurePages(e.currentTarget)
        const px = pagesPxAfterKey(e.key, pagesPx, railPx, minPx, extraPx)
        if (px === undefined) return
        e.preventDefault()
        e.stopPropagation()
        onChange(pagesPctOf(px, railPx))
      }}
    />
  )
}

/** The Pages section, the rail it sits in and the room kept under the Layers tree, in px. */
function measurePages(handle: HTMLElement) {
  const pages = handle.closest<HTMLElement>('[data-slot="pages-panel"]')!
  const rail = handle.closest<HTMLElement>('[data-slot="panel"]')!
  return {
    pagesPx: pages.getBoundingClientRect().height,
    railPx: rail.getBoundingClientRect().height,
    extraPx: layersExtraPx(rail),
  }
}
