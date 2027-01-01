import { useState, type ReactNode } from 'react'
import { useStore } from '../../lib/store'
import {
  api,
  ApiError,
  type DiscoveredSite,
  type GithubConnectionInfo,
  type RepoManifest,
  type RepoScreen,
} from '../../lib/api'
import { isResidentLimit } from '../TeamAllowance'
import { AppIcon } from '../ui/brand-mark'
import { RepoAgentGuide, type RepoGuideState } from '../RepoAgentGuide'
import type { GithubImportRunner } from '../../../shared/types'
import { clientIntegrations } from '../../integrations'
import { ImportStepFooter, ImportStepHeader, SourcePicker } from '../ImportSources'
import { importSources } from '../importSourceList'
import { posthog } from '../../lib/posthog'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { ArrowLeftIcon } from '../ui/icons'
import { SelectionBar, SelectionBarAction } from '../ui/selection-bar'
import { Input } from '../ui/input'
import { Field } from '../ui/field'
import { Checkbox, CheckboxCard } from '../ui/checkbox'
import { Modal, ModalActions, ModalLede, ModalSource, ModalTitle } from '../ui/modal'
import { useT } from '../../lib/i18n'
import { errorNoteCls, importNoteCls } from './notes'
import { SyncKeysSection } from './SyncKeysSection'
import { GithubSection } from './GithubSection'

export function ImportModal({
  canvasId,
  installPass,
  installError,
  initialSource = null,
  onClose,
  onFigma,
  onDone,
  onImporting,
  onQueued,
  onConnectAgent,
}: {
  canvasId: string
  installPass: string | null
  installError: string | null
  /** open straight on this source's screen (Home's picker already chose) */
  initialSource?: string | null
  onClose: () => void
  onFigma: () => void
  onDone: (frameIds: string[], failedCount: number, keepOpen?: boolean) => void
  /** an integration's import runs on as a task: frames land while the canvas is open */
  onImporting: (frameCount: number) => void
  onQueued: (cardCount: number, runner: GithubImportRunner, frameIds: string[], failedCount: number) => void
  /** open Connect AI over the import, for a repo import's own agent */
  onConnectAgent: () => void
}) {
  /* which source's screen is open — null is the picker; landing back from
     GitHub's install flow jumps straight to that screen */
  const t = useT()
  const [source, setSource] = useState<string | null>(installPass || installError ? 'github' : initialSource)
  const [url, setUrl] = useState('')
  const [wholeSite, setWholeSite] = useState(false)
  const [discovery, setDiscovery] = useState<DiscoveredSite | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<'discovering' | 'importing' | null>(null)
  const [error, setError] = useState<string | null>(null)
  /* an integration's import under review (the modal's whole view swaps) */
  const [integrationReview, setIntegrationReview] = useState<ReactNode | null>(null)
  /* a connected repo's screen manifest under review — the modal's third view */
  const [repoReview, setRepoReview] = useState<{ connection: GithubConnectionInfo; manifest: RepoManifest } | null>(
    null,
  )
  const [repoSelected, setRepoSelected] = useState<Set<string>>(new Set())
  const [extractSystem, setExtractSystem] = useState(true)
  const [showPages, setShowPages] = useState(false)
  /* a repo import with no Doop Agent: who should build it, then how to hand
     the cards to the person's own agent, since nothing starts on its own */
  const [repoGuide, setRepoGuide] = useState<RepoGuideState | null>(null)

  function errorMessage(caught: unknown, fallback: string) {
    if (caught instanceof ApiError) return String(caught.body.error ?? fallback)
    return caught instanceof Error ? caught.message.replace(/^\d+\s*/, '') : fallback
  }

  function normalizedUrl() {
    const clean = url.trim()
    return /^https?:\/\//i.test(clean) ? clean : `https://${clean}`
  }

  async function runSinglePage() {
    if (!url.trim() || busy) return
    setBusy('importing')
    setError(null)
    try {
      const frame = await api.importPage(canvasId, normalizedUrl())
      posthog.capture('page_imported')
      onDone([frame.id], 0)
    } catch (e) {
      setError(errorMessage(e, t('canvas.errImportFailed')))
      setBusy(null)
    }
  }

  async function discover() {
    if (!url.trim() || busy) return
    setBusy('discovering')
    setError(null)
    try {
      const found = await api.discoverSitePages(canvasId, normalizedUrl())
      setDiscovery(found)
      setSelected(new Set(found.pages.map((page) => page.url)))
      posthog.capture('site_pages_discovered', { page_count: found.pages.length, truncated: found.truncated })
      setBusy(null)
    } catch (e) {
      setError(errorMessage(e, t('canvas.errDiscoveryFailed')))
      setBusy(null)
    }
  }

  async function importSelected() {
    if (!discovery || !selected.size || busy) return
    setBusy('importing')
    setError(null)
    const urls = discovery.pages.filter((page) => selected.has(page.url)).map((page) => page.url)
    try {
      const result = await api.importSitePages(canvasId, urls)
      if (!result.frames.length) {
        const reason = result.failures[0]?.error
        setError(reason ? t('canvas.errNoPagesReason', { reason }) : t('canvas.errNoPages'))
        setBusy(null)
        return
      }
      posthog.capture('website_imported', {
        requested_count: urls.length,
        imported_count: result.frames.length,
        failed_count: result.failures.length,
      })
      onDone(
        result.frames.map((frame) => frame.id),
        result.failures.length,
      )
    } catch (e) {
      setError(errorMessage(e, t('canvas.errWebsiteImportFailed')))
      setBusy(null)
    }
  }

  function togglePage(pageUrl: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(pageUrl)) next.delete(pageUrl)
      else next.add(pageUrl)
      return next
    })
  }

  /* screens can share a route across kinds (a page and its committed dist
     HTML) — key rows by kind + route */
  const screenKey = (s: RepoScreen) => `${s.kind}|${s.route}`

  function openRepoReview(connection: GithubConnectionInfo, manifest: RepoManifest) {
    setRepoReview({ connection, manifest })
    setExtractSystem(!(manifest.needsAgent && manifest.screens.some((screen) => screen.source === 'static')))
    setRepoSelected(new Set())
    setShowPages(false)
    setError(null)
  }

  function toggleScreen(key: string) {
    setRepoSelected((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  /* an agent of their own connected from the guide: import again, for it */
  function retryRepoImport() {
    setRepoGuide(null)
    void importRepoScreens()
  }

  async function importRepoScreens() {
    if (!repoReview || busy || (!repoSelected.size && !extractSystem)) return
    setBusy('importing')
    setError(null)
    const screens = repoReview.manifest.screens.filter((s) => repoSelected.has(screenKey(s)))
    try {
      const result = await api.importGithubScreens(canvasId, repoReview.connection.id, screens, extractSystem)
      const runner = result.runner ?? { kind: 'doop' as const }
      const frames = result.frames ?? []
      const failures = result.failures ?? []
      const failedCount = failures.length + result.rejected.length
      const queued = result.cards.length || result.handedOver || 0
      if (frames.length || queued || runner.kind === 'agent') {
        posthog.capture('github_screens_imported', {
          requested_count: screens.length,
          imported_count: frames.length,
          queued_count: queued,
          rejected_count: result.rejected.length,
          runner: result.runner?.kind,
        })
      }
      if (result.needsAgent || runner.kind === 'agent') {
        if (frames.length || failures.length) onDone(frames, failedCount, true)
        if (result.needsAgent) {
          setRepoGuide({ stage: 'connect' })
        } else if (runner.kind === 'agent') {
          /* cards already waiting for it keep their place: show those */
          const waiting = result.cards.length
            ? result.cards
            : useStore
                .getState()
                .tasks.filter(
                  (task) =>
                    task.payload?.outside &&
                    task.payload.connectionId === repoReview.connection.id &&
                    !task.endedAt &&
                    !task.failedAt,
                )
                .map((task) => task.id)
          setRepoGuide({ stage: 'agent', cardIds: waiting, client: runner.client })
        }
        setBusy(null)
        return
      }
      if (queued) {
        onQueued(queued, runner, frames, failedCount)
        return
      }
      if (frames.length) {
        onDone(frames, failedCount)
        return
      }
      const failure = failures[0]
      setError(
        failure
          ? t('canvas.errNoPagesReason', { reason: failure.error })
          : t(result.rejected.length ? 'canvas.errScreensGone' : 'canvas.errAlreadyOnBoard'),
      )
      setBusy(null)
    } catch (e) {
      if (isResidentLimit(e)) {
        /* nobody can build it yet: ask who should, without losing the pick */
        setRepoGuide({ stage: 'connect' })
        setBusy(null)
        return
      }
      setError(errorMessage(e, t('canvas.errRepoImportFailed')))
      setBusy(null)
    }
  }

  const selectedCount = selected.size
  const laneLabel: Record<RepoScreen['source'], string> = {
    static: t('canvas.laneStatic'),
    placeholder: t('canvas.lanePlaceholder'),
  }
  const kindLabel = (s: RepoScreen) =>
    s.kind === 'component'
      ? t('canvas.kindComponent')
      : s.kind === 'story'
        ? t('canvas.kindStory')
        : laneLabel[s.source]
  const KIND_ORDER: Record<RepoScreen['kind'], number> = { component: 0, story: 1, static: 2, page: 3 }
  const allScreens = repoReview?.manifest.screens ?? []
  const pageCount = allScreens.filter((s) => s.kind === 'page').length
  const visibleScreens = allScreens
    .filter((s) => showPages || s.kind !== 'page')
    .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind])
  /* the import button names what goes: "Import design system + 3 components" */
  const repoCount = repoSelected.size
  const pickedOnlyComponents = visibleScreens
    .filter((s) => repoSelected.has(screenKey(s)))
    .every((s) => s.kind === 'component' || s.kind === 'story')
  const repoImportItems = [
    extractSystem ? t('canvas.repoPieceSystem') : '',
    repoCount
      ? pickedOnlyComponents
        ? t('canvas.repoPieceComponents', { count: repoCount })
        : t('canvas.repoPieceScreens', { count: repoCount })
      : '',
  ]
    .filter(Boolean)
    .join(' + ')

  const picking = !repoReview && !discovery && source === null
  return (
    <Modal
      /* the source list reads best narrow; every screen after it takes the review width */
      size={picking ? 'lg' : 'xl'}
      className={picking ? undefined : 'sm:max-w-[820px]'}
      onClose={() => !busy && onClose()}
    >
      <>
        {integrationReview ? (
          integrationReview
        ) : repoGuide && repoReview ? (
          <RepoAgentGuide
            canvasId={canvasId}
            repo={repoReview.connection.repo}
            state={repoGuide}
            onConnectAgent={onConnectAgent}
            onAgentConnected={retryRepoImport}
            onClose={onClose}
          />
        ) : repoReview ? (
          <>
            <div className="flex flex-col gap-[5px]">
              <ModalTitle>{t('canvas.repoTitle')}</ModalTitle>
              <ModalSource
                href={`https://github.com/${repoReview.connection.repo}/tree/${repoReview.connection.branch.split('/').map(encodeURIComponent).join('/')}`}
              >
                {repoReview.connection.repo}
                <span className="text-ink-ghost">@{repoReview.connection.branch}</span>
              </ModalSource>
            </div>
            <ModalLede>
              {repoReview.manifest.framework
                ? `${t('canvas.repoFramework', { framework: repoReview.manifest.framework })} `
                : ''}
              {t('canvas.repoLede')}
            </ModalLede>
            <div role="status" data-testid="github-review-status" className="mb-3">
              <p className={importNoteCls}>
                {t('canvas.repoConnected', { repo: repoReview.connection.repo })}{' '}
                {t('canvas.repoFound', { count: visibleScreens.length })}
                {!repoReview.connection.frames && ` ${t('canvas.repoNothingYet')}`}
              </p>
              {repoReview.manifest.native && <p className={importNoteCls}>{t('canvas.repoNative')}</p>}
              {['react-native', 'flutter'].includes(repoReview.manifest.framework ?? '') && (
                <p className={importNoteCls}>{t('canvas.repoCrossPlatform')}</p>
              )}
              {repoReview.manifest.needsAgent && <p className={importNoteCls}>{t('canvas.repoNeedsAgent')}</p>}
              {repoReview.manifest.geminiPilot && <p className={importNoteCls}>{t('canvas.repoGeminiPilot')}</p>}
            </div>
            <CheckboxCard
              checked={extractSystem}
              disabled={!!busy}
              onChange={setExtractSystem}
              title={t('canvas.extractTitle')}
              description={t('canvas.extractDescription')}
            />
            <SelectionBar
              className="mt-4"
              count={repoSelected.size}
              total={visibleScreens.length}
              actions={
                <>
                  <SelectionBarAction
                    disabled={!!busy}
                    onClick={() => setRepoSelected(new Set(visibleScreens.map(screenKey)))}
                  >
                    {t('canvas.selectAll')}
                  </SelectionBarAction>
                  <SelectionBarAction disabled={!!busy} onClick={() => setRepoSelected(new Set())}>
                    {t('canvas.clear')}
                  </SelectionBarAction>
                </>
              }
            />
            <div
              className={cn(
                'max-h-[calc(100dvh-390px)] overflow-y-auto rounded-card border border-line bg-paper transition-opacity sm:max-h-[min(350px,calc(100vh-390px))]',
                busy && 'opacity-[0.58]',
              )}
              role="group"
              aria-label={t('canvas.screensToImport')}
            >
              {visibleScreens.map((screen, index) => (
                <label
                  className="relative grid min-h-[58px] cursor-pointer grid-cols-[20px_24px_minmax(0,1fr)_auto] items-center gap-2.5 border-b border-line bg-surface px-3 py-[9px] last:border-b-0 hover:bg-paper"
                  key={screenKey(screen)}
                >
                  <Checkbox
                    checked={repoSelected.has(screenKey(screen))}
                    disabled={!!busy}
                    onChange={() => toggleScreen(screenKey(screen))}
                  />
                  <span className="font-mono text-micro text-ink-faint">{String(index + 1).padStart(2, '0')}</span>
                  <span className="min-w-0">
                    <b className="block overflow-hidden whitespace-nowrap text-ellipsis text-body text-ink">
                      {screen.title}
                    </b>
                    <span className="mt-[3px] block overflow-hidden whitespace-nowrap text-ellipsis font-mono text-micro text-ink-faint">
                      {screen.route}
                    </span>
                  </span>
                  <span
                    className={cn(
                      'rounded-full px-2 py-[3px] text-micro font-medium',
                      screen.source === 'placeholder'
                        ? 'bg-paper-deep text-ink-faint'
                        : 'bg-accent-ink/10 text-accent-ink',
                    )}
                  >
                    {kindLabel(screen)}
                  </span>
                </label>
              ))}
            </div>
            {pageCount > 0 && (
              <Button
                variant="bare"
                size="inline"
                className="mt-2 self-start text-ink-faint"
                disabled={!!busy}
                onClick={() => setShowPages((v) => !v)}
              >
                {showPages ? t('canvas.hidePages') : t('canvas.showPages', { count: pageCount })}
              </Button>
            )}
            {/* Compose screens are not read from the source: they come from the app's published build */}
            {!repoReview.manifest.screens.length && (
              <Button
                className="mt-2 self-start"
                disabled={!!busy}
                onClick={() => {
                  onClose()
                  useStore.getState().setMountPickerOpen(true)
                }}
              >
                {t('canvas.repoCompose')}
              </Button>
            )}
            {repoReview.manifest.truncated && <p className={importNoteCls}>{t('canvas.repoTruncated')}</p>}
            {busy === 'importing' && (
              <p className={cn(importNoteCls, 'text-accent-ink')}>{t('canvas.repoImporting')}</p>
            )}
            {error && <p className={errorNoteCls}>{error}</p>}
            <ModalActions className="justify-between">
              <Button
                variant="ghost"
                disabled={!!busy}
                onClick={() => {
                  setRepoReview(null)
                  setError(null)
                }}
              >
                <ArrowLeftIcon size={14} />
                {t('common.back')}
              </Button>
              <Button
                variant="primary"
                disabled={!!busy || (!repoSelected.size && !extractSystem)}
                onClick={importRepoScreens}
              >
                {busy === 'importing'
                  ? t('canvas.importing')
                  : repoImportItems && t('canvas.repoImport', { items: repoImportItems })}
              </Button>
            </ModalActions>
          </>
        ) : !discovery ? (
          <>
            {source === null ? (
              <SourcePicker
                onPick={(id) => {
                  if (id === 'figma') onFigma()
                  else setSource(id)
                }}
                sources={importSources(t)}
              />
            ) : source === 'website' ? (
              <>
                <ImportStepHeader
                  icon={<AppIcon brand="website" size={40} />}
                  title={t('canvas.websiteTitle')}
                  lede={t('canvas.websiteLede')}
                />
                <Field className="mt-[22px]" label={t('canvas.websiteUrl')} labelVariant="form" htmlFor="import-url">
                  <Input
                    id="import-url"
                    variant="well"
                    inputSize="lg"
                    className="font-mono"
                    autoFocus
                    placeholder="https://example.com"
                    value={url}
                    disabled={!!busy}
                    onChange={(e) => {
                      setUrl(e.target.value)
                      setError(null)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        if (wholeSite) void discover()
                        else void runSinglePage()
                      }
                    }}
                  />
                </Field>
                <CheckboxCard
                  checked={wholeSite}
                  disabled={!!busy}
                  onChange={(next) => {
                    setWholeSite(next)
                    setError(null)
                  }}
                  title={
                    <>
                      {t('canvas.wholeSiteTitle')}{' '}
                      <em className="ml-[7px] rounded-full bg-paper-deep px-1.5 py-px text-micro font-medium not-italic text-ink-faint">
                        {t('canvas.optional')}
                      </em>
                    </>
                  }
                  description={t('canvas.wholeSiteDescription')}
                />
                {error && <p className={errorNoteCls}>{error}</p>}
                <ImportStepFooter note={t('canvas.websiteNote')} onBack={() => setSource(null)} backDisabled={!!busy}>
                  <Button
                    variant="primary"
                    disabled={!!busy || !url.trim()}
                    onClick={wholeSite ? discover : runSinglePage}
                  >
                    {busy === 'discovering'
                      ? t('canvas.findingPages')
                      : busy === 'importing'
                        ? t('canvas.importing')
                        : wholeSite
                          ? t('canvas.discoverPages')
                          : t('canvas.importPage')}
                  </Button>
                </ImportStepFooter>
              </>
            ) : source === 'liveapp' ? (
              <SyncKeysSection canvasId={canvasId} onBack={() => setSource(null)} />
            ) : source === 'github' ? (
              <GithubSection
                canvasId={canvasId}
                installPass={installPass}
                installError={installError}
                onReview={openRepoReview}
                onBack={() => setSource(null)}
              />
            ) : (
              clientIntegrations.map(
                (integration) =>
                  integration.id === source &&
                  integration.ImportSection && (
                    <integration.ImportSection
                      key={integration.id}
                      canvasId={canvasId}
                      setReview={setIntegrationReview}
                      onImporting={onImporting}
                      onClose={onClose}
                      onBack={() => setSource(null)}
                    />
                  ),
              )
            )}
          </>
        ) : (
          <>
            <div className="flex flex-col gap-[5px]">
              <ModalTitle>{t('canvas.choosePages')}</ModalTitle>
              <ModalSource href={discovery.siteUrl}>{new URL(discovery.siteUrl).hostname}</ModalSource>
            </div>
            <ModalLede>{t('canvas.pagesFound', { count: discovery.pages.length })}</ModalLede>
            <SelectionBar
              className="mt-5"
              count={selectedCount}
              total={discovery.pages.length}
              actions={
                <>
                  <SelectionBarAction
                    disabled={!!busy}
                    onClick={() => setSelected(new Set(discovery.pages.map((p) => p.url)))}
                  >
                    {t('canvas.selectAll')}
                  </SelectionBarAction>
                  <SelectionBarAction disabled={!!busy} onClick={() => setSelected(new Set())}>
                    {t('canvas.clear')}
                  </SelectionBarAction>
                </>
              }
            />
            <div
              className={cn(
                'max-h-[calc(100dvh-390px)] overflow-y-auto rounded-card border border-line bg-paper transition-opacity sm:max-h-[min(350px,calc(100vh-390px))]',
                busy && 'opacity-[0.58]',
              )}
              role="group"
              aria-label={t('canvas.pagesToImport')}
            >
              {discovery.pages.map((page, index) => {
                const pageUrl = new URL(page.url)
                let pathname = pageUrl.pathname
                try {
                  pathname = decodeURIComponent(pathname)
                } catch {
                  /* Keep the encoded path when a site contains a malformed escape. */
                }
                const path = pathname + pageUrl.search
                return (
                  <label
                    className="relative grid min-h-[58px] cursor-pointer grid-cols-[20px_24px_minmax(0,1fr)] items-center gap-2.5 border-b border-line bg-surface px-3 py-[9px] last:border-b-0 hover:bg-paper"
                    key={page.url}
                  >
                    <Checkbox
                      checked={selected.has(page.url)}
                      disabled={!!busy}
                      onChange={() => togglePage(page.url)}
                    />
                    <span className="font-mono text-micro text-ink-faint">{String(index + 1).padStart(2, '0')}</span>
                    <span className="min-w-0">
                      <b className="block overflow-hidden whitespace-nowrap text-ellipsis text-body text-ink">
                        {page.title}
                      </b>
                      <span className="mt-[3px] block overflow-hidden whitespace-nowrap text-ellipsis font-mono text-micro text-ink-faint">
                        {path || '/'}
                      </span>
                    </span>
                  </label>
                )
              })}
            </div>
            {discovery.truncated && <p className={importNoteCls}>{t('canvas.pagesTruncated')}</p>}
            {busy === 'importing' && (
              <p className={cn(importNoteCls, 'text-accent-ink')}>
                {t('canvas.capturingPages', { count: selectedCount })}
              </p>
            )}
            {error && <p className={errorNoteCls}>{error}</p>}
            <ModalActions className="justify-between">
              <Button
                variant="ghost"
                disabled={!!busy}
                onClick={() => {
                  setDiscovery(null)
                  setError(null)
                }}
              >
                <ArrowLeftIcon size={14} />
                {t('common.back')}
              </Button>
              <Button variant="primary" disabled={!!busy || !selectedCount} onClick={importSelected}>
                {busy === 'importing'
                  ? t('canvas.importingCount', { count: selectedCount })
                  : t('canvas.importPages', { count: selectedCount })}
              </Button>
            </ModalActions>
          </>
        )}
      </>
    </Modal>
  )
}
