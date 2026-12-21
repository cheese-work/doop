import { useT } from '@/lib/i18n'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuCaption,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { PanelLeftIcon } from './ui/icons'
import { barPillBtn } from './TopBar'

/**
 * The bar's one fixed place for the side panels: each is on or off here whatever its own close button did, and
 * Focus Compose clears both sides and fits the Compose frame. Closing the menu hands the focus back to its button.
 * Only the view changes: no frame, build or size is touched.
 */
export function PanelsMenu({
  layers,
  onLayers,
  inspect,
  inspectAvailable,
  onInspect,
  agents,
  agentsAvailable,
  onAgents,
  focusAvailable,
  onFocusCompose,
  onShowAll,
}: {
  layers: boolean
  onLayers: (on: boolean) => void
  inspect: boolean
  inspectAvailable: boolean
  onInspect: (on: boolean) => void
  agents: boolean
  agentsAvailable: boolean
  onAgents: (on: boolean) => void
  /** a Compose (mounted) frame to fit: the selected one, else the page's first */
  focusAvailable: boolean
  onFocusCompose: () => void
  onShowAll: () => void
}) {
  const t = useT()
  const allOn = layers && (inspect || !inspectAvailable) && (agents || !agentsAvailable)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="bare" className={barPillBtn} aria-label={t('canvas.panelsMenuLabel')} data-panels-menu="">
          <PanelLeftIcon className="size-3.5" />
          {t('canvas.panelsMenu')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent width="md" align="end">
        <DropdownMenuCaption>{t('canvas.panelsCaption')}</DropdownMenuCaption>
        <DropdownMenuCheckboxItem
          checked={layers}
          onCheckedChange={(on) => onLayers(on === true)}
          data-panel-toggle="layers"
        >
          {t('canvas.panelsLayers')}
        </DropdownMenuCheckboxItem>
        {inspectAvailable && (
          <DropdownMenuCheckboxItem
            checked={inspect}
            onCheckedChange={(on) => onInspect(on === true)}
            data-panel-toggle="inspect"
          >
            {t('canvas.panelsInspect')}
          </DropdownMenuCheckboxItem>
        )}
        {agentsAvailable && (
          <DropdownMenuCheckboxItem
            checked={agents}
            onCheckedChange={(on) => onAgents(on === true)}
            data-panel-toggle="agents"
          >
            {t('canvas.panelsAgents')}
          </DropdownMenuCheckboxItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={!focusAvailable}
          onSelect={onFocusCompose}
          description={t('canvas.panelsFocusComposeHint')}
          data-panel-focus-compose=""
        >
          {t('canvas.panelsFocusCompose')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={allOn} onSelect={onShowAll} data-panel-show-all="">
          {t('canvas.panelsShowAll')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
