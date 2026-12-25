import type { CSSProperties, Ref } from 'react'
import { canEditOpenCanvas, useStore, type PanelTab } from '../lib/store'
import { useOpenThreadCount } from '../lib/comments'
import { navigate } from '../App'
import { cn } from '@/lib/utils'
import { Tooltip } from './ui/tooltip'
import { Toolbar, ToolbarButton, ToolbarControl, ToolbarDot } from './ui/toolbar'
import { offersFeedback, openFeedback } from '../lib/feedback'
import { currentMe } from '../lib/me'
import {
  BookOpenIcon,
  CommentIcon,
  GearIcon,
  HelpIcon,
  HistoryIcon,
  MegaphoneIcon,
  PulseIcon,
  SlidersIcon,
  SparkIcon,
} from './ui/icons'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu'
import { openSupportChat } from '../lib/posthog'
import { AccountMenu } from './DashShell'
import { useT } from '../lib/i18n'
import { useBuildInfo } from '../lib/buildInfo'

const island = 'pointer-events-auto absolute z-[38]'
/* docked, both islands share one full-height column instead */
const dockedIsland = 'rounded-none bg-transparent shadow-none'

/** The right-hand icon islands, sitting just left of the open panels. The top
 *  island offers what is hidden: the Inspector for a selected frame, and one
 *  button per tab of the Agents panel (agents, comments, activity, memory),
 *  each opening the panel on that tab, with a live dot while an agent works or
 *  a message waits. Open panels close from their own header. The bottom
 *  island holds Settings, Help (docs, support chat) and your account menu. Docked, the two
 *  share one column at full height, the second at its foot. */
export function SideRail({
  style,
  agentsOpen,
  onToggleAgents,
  inspectorOpen,
  inspectorAvailable,
  inspectTarget = 'frame',
  onToggleInspector,
  inspectorTriggerRef,
  docked = false,
  guest = false,
}: {
  /** carries `right`, so the islands follow the panels as they open */
  style: CSSProperties
  docked?: boolean
  /** a signed-out visitor: no panels to open, no settings, no name to change */
  guest?: boolean
  agentsOpen: boolean
  onToggleAgents: () => void
  inspectorOpen: boolean
  /** the properties slot has something to show: a frame, or the page itself */
  inspectorAvailable: boolean
  /** what the slot would open: the picked element, the selected frame, or the page's settings */
  inspectTarget?: 'element' | 'frame' | 'page'
  onToggleInspector: () => void
  inspectorTriggerRef?: Ref<HTMLButtonElement>
}) {
  const t = useT()
  const build = useBuildInfo()
  const setPanelTab = useStore((s) => s.setPanelTab)
  const openTab = (tab: PanelTab) => {
    setPanelTab(tab)
    onToggleAgents()
  }
  const showInspector = inspectorAvailable

  const islandStyle = docked ? undefined : style
  const islands = (
    <>
      {(showInspector || (!agentsOpen && !guest)) && (
        <Toolbar
          aria-label={t('canvas.canvasPanels')}
          orientation="vertical"
          className={docked ? dockedIsland : cn(island, 'top-2.5')}
          style={islandStyle}
        >
          {showInspector && (
            <ToolbarControl
              ref={inspectorTriggerRef}
              data-testid="canvas-inspector-toggle"
              aria-pressed={inspectorOpen}
              aria-expanded={inspectorOpen}
              className={inspectorOpen ? 'bg-paper-deep text-ink' : undefined}
              label={
                inspectTarget === 'element'
                  ? t('canvas.inspectElement')
                  : inspectTarget === 'frame'
                    ? t('canvas.inspectFrame')
                    : t('canvas.pageSettings')
              }
              onClick={onToggleInspector}
            >
              <SlidersIcon />
            </ToolbarControl>
          )}
          {!agentsOpen && !guest && <PanelTabButtons onOpen={openTab} />}
        </Toolbar>
      )}
      <Toolbar
        aria-label={t('shell.account')}
        orientation="vertical"
        className={cn(docked ? cn(dockedIsland, 'mt-auto') : cn(island, 'bottom-3.5'), 'gap-1.5')}
        style={islandStyle}
      >
        {!guest && (
          <ToolbarControl label={t('shell.settings')} onClick={() => navigate('/settings')}>
            <GearIcon />
          </ToolbarControl>
        )}
        <DropdownMenu>
          <Tooltip label={t('canvas.help')} side="left">
            <DropdownMenuTrigger asChild>
              <ToolbarButton
                aria-label={t('canvas.help')}
                className="data-[state=open]:bg-paper-deep data-[state=open]:text-ink"
              >
                <HelpIcon />
              </ToolbarButton>
            </DropdownMenuTrigger>
          </Tooltip>
          <DropdownMenuContent side="left" align="end" width="sm">
            <DropdownMenuItem asChild>
              <a href="/docs" target="_blank" rel="noopener noreferrer">
                <BookOpenIcon /> {t('canvas.docs')}
              </a>
            </DropdownMenuItem>
            {!guest && (
              <DropdownMenuItem asChild>
                <a href="/changelog" target="_blank" rel="noopener noreferrer">
                  <HistoryIcon /> {t('changelog.title')}
                </a>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => openSupportChat()}>
              <CommentIcon /> {t('canvas.contactSupport')}
            </DropdownMenuItem>
            {build && (
              <p className="px-2 py-1 font-mono text-caption text-ink-faint" title={build.commit}>
                {build.label}
              </p>
            )}
            {/* read when the menu opens, by which time /api/me has answered */}
            {!guest && offersFeedback(currentMe()) && (
              <DropdownMenuItem onSelect={openFeedback}>
                <MegaphoneIcon /> {t('shell.sendFeedback')}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {/* the same account menu the dashboard rail opens, rather than
            jumping straight into renaming */}
        {!guest && <AccountMenu face side="left" align="end" />}
      </Toolbar>
    </>
  )
  if (!docked) return islands
  return (
    <div
      className="pointer-events-auto absolute inset-y-0 z-[38] flex w-10 flex-col items-center border-l border-line-soft bg-surface pb-3"
      style={style}
    >
      {islands}
    </div>
  )
}

/** One button per tab of the Agents panel — agents, comments, activity,
 *  memory — each opening the panel on that tab, with a live dot while an
 *  agent works or a message waits. Someone who cannot edit gets comments
 *  only: the agents, the activity feed and memory are the editors' tools. The desktop island stacks them; on phones
 *  they run along the top-right corner as their own island. */
function PanelTabButtons({
  onOpen,
  tooltipSide = 'left',
}: {
  onOpen: (tab: PanelTab) => void
  tooltipSide?: 'left' | 'bottom'
}) {
  const t = useT()
  const working = useStore((s) => s.tasks.filter((t) => t.agentName && !t.endedAt && !t.failedAt).length)
  const proposalPending = useStore((s) => s.proposals.some((p) => p.status === 'pending'))
  const openThreads = useOpenThreadCount()
  const canEdit = useStore(canEditOpenCanvas)
  const comments = (
    <ToolbarControl
      side={tooltipSide}
      label={openThreads ? t('canvas.commentsOpen', { open: openThreads }) : t('canvas.comments')}
      onClick={() => onOpen('comments')}
    >
      <CommentIcon />
      {openThreads > 0 && <ToolbarDot className="bg-brand" />}
    </ToolbarControl>
  )
  if (!canEdit) return comments
  return (
    <>
      <ToolbarControl
        side={tooltipSide}
        label={working ? t('canvas.agentsWorking', { working }) : t('canvas.agents')}
        onClick={() => onOpen('tasks')}
      >
        <SparkIcon />
        {working > 0 && <ToolbarDot className="bg-success" />}
      </ToolbarControl>
      {comments}
      <ToolbarControl side={tooltipSide} label={t('canvas.activity')} onClick={() => onOpen('activity')}>
        <PulseIcon />
      </ToolbarControl>
      <ToolbarControl
        side={tooltipSide}
        label={proposalPending ? t('canvas.memorySuggestion') : t('canvas.memory')}
        onClick={() => onOpen('memory')}
      >
        <BookOpenIcon />
        {proposalPending && <ToolbarDot className="bg-brand" />}
      </ToolbarControl>
    </>
  )
}

/** The phone-sized island of those buttons, in the top-right corner under the bar. */
export function MobilePanelTabs({
  onOpen,
  inspector,
  inspectorTriggerRef,
  showAgents = true,
}: {
  onOpen: (tab: PanelTab) => void
  inspector?: { open: boolean; target: 'frame' | 'page'; onToggle: () => void }
  inspectorTriggerRef?: Ref<HTMLButtonElement>
  showAgents?: boolean
}) {
  const t = useT()
  return (
    <Toolbar aria-label={t('canvas.canvasPanels')} className={cn(island, 'top-2 right-2')}>
      {inspector && (
        <ToolbarControl
          ref={inspectorTriggerRef}
          side="bottom"
          data-testid="canvas-inspector-toggle"
          aria-pressed={inspector.open}
          aria-expanded={inspector.open}
          className={inspector.open ? 'bg-paper-deep text-ink' : undefined}
          label={inspector.target === 'frame' ? t('canvas.inspectFrame') : t('canvas.pageSettings')}
          onClick={inspector.onToggle}
        >
          <SlidersIcon />
        </ToolbarControl>
      )}
      {showAgents && <PanelTabButtons onOpen={onOpen} tooltipSide="bottom" />}
    </Toolbar>
  )
}
