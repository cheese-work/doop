import { createContext, useEffect, useMemo, useState } from 'react'
import { detectMountUrl, isSafeMountPath } from '../../shared/mountApps'
import type { Frame } from '../../shared/types'
import { mountMetaUrl } from './mountBuild'
import { MOUNT_VIEW } from './pageLink'
import { usePageView } from './pageUrl'

type View = { id: string; width: number; locale: string; textSize: number }

type MountPageView = {
  source: string | null
  requested: string | null
  selected?: View
  views: View[]
  loading: boolean
  failed: boolean
}

const NO_VIEWS: View[] = []

export const MountPageViewContext = createContext<MountPageView | null>(null)

function parseViews(raw: unknown): View[] {
  if (!Array.isArray(raw)) return []
  const views = new Map<string, View>()
  for (const id of raw) {
    if (typeof id !== 'string' || !MOUNT_VIEW.test(id)) continue
    const [width, locale, textSize = '100'] = id.split('.')
    const dp = Number(width)
    if (dp >= 600) continue
    views.set(id, { id, width: dp, locale: locale!, textSize: Number(textSize) })
  }
  return [...views.values()]
}

export function viewSource(url: string): string | null {
  return isSafeMountPath(url) ? mountMetaUrl(url) : null
}

export function useMountPageView(frames: Frame[], pageId: string | null): MountPageView {
  const requested = usePageView()
  const source = useMemo(() => {
    const sources = new Set<string>()
    for (const frame of frames) {
      const url = detectMountUrl(frame.html)
      const source = url && viewSource(url)
      if (source) sources.add(source)
    }
    return sources.size === 1 ? [...sources][0]! : null
  }, [frames])
  const [loaded, setLoaded] = useState<{ source: string; pageId: string | null; views: View[]; failed: boolean }>()
  useEffect(() => {
    if (!source) return
    const controller = new AbortController()
    // A build advertises exact combinations for all its screens in meta.json.
    // At launch it reads ?view=<width>.<locale>[.<textSize>].
    async function load(path: string) {
      try {
        const res = await fetch(path, { cache: 'no-store', signal: controller.signal })
        const body = res.ok ? ((await res.json()) as { views?: unknown } | null) : null
        if (!controller.signal.aborted) {
          setLoaded({ source: path, pageId, views: parseViews(body?.views), failed: !res.ok && res.status !== 404 })
        }
      } catch {
        if (!controller.signal.aborted) setLoaded({ source: path, pageId, views: [], failed: true })
      }
    }
    void load(source)
    return () => controller.abort()
  }, [source, pageId])

  const current = loaded?.source === source && loaded.pageId === pageId ? loaded : undefined
  return useMemo(() => {
    const views = current?.views ?? NO_VIEWS
    return {
      source,
      requested,
      selected: views.find((view) => view.id === requested),
      views,
      loading: !!source && !current,
      failed: current?.failed ?? false,
    }
  }, [current, requested, source])
}

export function mountUrlWithPageView(url: string, view: string): string {
  const target = new URL(url, 'http://doop.invalid')
  target.searchParams.set('view', view)
  return `${target.pathname}${target.search}${target.hash}`
}

/** The scale of mount viewport coordinates inside the saved frame. */
export function mountViewFit(frameWidth: number, viewWidth?: number): number {
  return viewWidth ? Math.min(1, frameWidth / viewWidth) : 1
}
