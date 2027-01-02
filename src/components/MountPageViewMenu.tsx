import { useContext } from 'react'
import { MountPageViewContext } from '../lib/mountPageView'
import { setPageView } from '../lib/pageUrl'
import { Toolbar, ToolbarButton } from './ui/toolbar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' })

function languageName(locale: string) {
  try {
    return languageNames.of(locale) ?? locale
  } catch {
    return locale
  }
}

export function MountPageViewMenu() {
  const view = useContext(MountPageViewContext)
  if (!view?.source) return null
  const { views, selected, requested, loading, failed } = view
  const reference = selected ?? views[0]
  const widths = [...new Set([320, ...views.map((option) => option.width)])].sort((a, b) => a - b)
  const locales = [...new Set(views.map((option) => option.locale))].sort((a, b) =>
    languageName(a).localeCompare(languageName(b)),
  )
  const forSize = views.filter((option) => option.width === reference?.width && option.locale === reference.locale)
  const textSizes = [...new Set(forSize.map((option) => option.textSize))].sort((a, b) => a - b)

  function item(label: string, id: string | undefined) {
    return (
      <DropdownMenuItem key={label} className="min-h-11" disabled={!id} onSelect={() => setPageView(id ?? null)}>
        {label}
        {!id && <span className="ml-auto">Missing</span>}
        {!!id && id === selected?.id && (
          <span aria-label="Selected" className="ml-auto">
            ✓
          </span>
        )}
      </DropdownMenuItem>
    )
  }

  return (
    <Toolbar className="pointer-events-auto h-11 p-0">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <ToolbarButton
            aria-label="Preview variants"
            aria-describedby={requested && !selected ? 'mount-page-view-status' : undefined}
            className="h-11 min-w-11 w-auto px-2 md:h-11 md:min-w-11 md:w-auto md:px-2"
          >
            {selected ? `${selected.width} · ${languageName(selected.locale)}` : requested ? 'Variant' : 'Variants'}
          </ToolbarButton>
        </DropdownMenuTrigger>
        {requested && !selected && (
          <span className="sr-only" id="mount-page-view-status" role="status">
            {loading ? 'Checking preview variants' : 'Requested preview variant is unavailable'}
          </span>
        )}
        <DropdownMenuContent side="top" align="start">
          <DropdownMenuItem className="min-h-11" onSelect={() => setPageView(null)}>
            Default preview
          </DropdownMenuItem>
          {loading ? (
            <DropdownMenuItem disabled className="min-h-11">
              Loading build variants…
            </DropdownMenuItem>
          ) : failed ? (
            <DropdownMenuItem disabled className="min-h-11">
              Could not read build variants
            </DropdownMenuItem>
          ) : (
            <>
              <DropdownMenuSeparator />
              <div className="px-2.5 py-1 text-caption text-ink-soft">Form factor</div>
              {widths.map((width) => {
                const options = views.filter((option) => option.width === width)
                const next =
                  options.find(
                    (option) => option.locale === reference?.locale && option.textSize === reference.textSize,
                  ) ??
                  options.find((option) => option.locale === reference?.locale) ??
                  (selected ? undefined : options[0])
                const label = width === 320 ? 'Small phone 320' : `Phone ${width}`
                return item(label, next?.id)
              })}
              {item('Foldable', undefined)}
              {item('Tablet', undefined)}
              {item('Landscape', undefined)}
              <DropdownMenuSeparator />
              <div className="px-2.5 py-1 text-caption text-ink-soft">Language</div>
              {locales.length === 0 && (
                <DropdownMenuItem disabled className="min-h-11">
                  No languages advertised
                </DropdownMenuItem>
              )}
              {locales.map((locale) => {
                const options = views.filter((option) => option.width === reference?.width && option.locale === locale)
                const next = options.find((option) => option.textSize === reference?.textSize) ?? options[0]
                return item(languageName(locale), next?.id)
              })}
              {textSizes.length > 1 && (
                <>
                  <DropdownMenuSeparator />
                  <div className="px-2.5 py-1 text-caption text-ink-soft">Text size</div>
                  {textSizes.map((size) => item(`${size}%`, forSize.find((option) => option.textSize === size)?.id))}
                </>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </Toolbar>
  )
}
