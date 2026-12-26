/**
 * The Code tab's Kotlin laid out as Android Studio's Reformat Code would (RC-524). The mount host formats
 * (`POST /api/mounts/format`); showing that changes nothing. A draft typed over the formatted view is written as the
 * original file plus the changed statements alone.
 */
import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { isKotlinLanguage } from '../../shared/kotlinSyntax'
import { mapLines, sameCode, spliceFormatted } from '../../shared/kotlinSplice'
import { mountAppSlug } from './mountBuild'
import type { MountSource } from './neutralMountBridge'
import { useStore } from './store'

const FORMAT_TIMEOUT_MS = 30_000
const MAX_CACHED = 20
const asking = new Map<string, Promise<string | null>>()
/** file text → how the Code tab shows it */
const useViews = create<{ views: Record<string, string> }>(() => ({ views: {} }))

const viewKey = (app: string, path: string, content: string) => JSON.stringify([app, path, content])

/** The first view of a text stays: what a person is reading or typing in does not move under them. */
function remember(key: string, view: string): string {
  const { views } = useViews.getState()
  const known = views[key]
  if (known !== undefined) return known
  const kept = Object.entries(views).slice(1 - MAX_CACHED)
  useViews.setState({ views: Object.fromEntries([...kept, [key, view]]) })
  return view
}

/** The hosted app whose host can format this file, or null: another kind of mount, or not Kotlin. */
function formatterApp(frameId: string, language: string, filePath: string): string | null {
  const url = useStore.getState().mountFrames[frameId]?.url
  return url && isKotlinLanguage(language, filePath) ? mountAppSlug(url) : null
}

async function requestFormat(app: string, path: string, content: string): Promise<string | null> {
  try {
    const res = await fetch('/api/mounts/format', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app, path, content }),
      signal: AbortSignal.timeout(FORMAT_TIMEOUT_MS),
    })
    if (!res.ok) return null
    const body = (await res.json()) as { content?: unknown }
    /* an answer that changes the code is never shown */
    return typeof body.content === 'string' && sameCode(content, body.content) ? body.content : null
  } catch {
    return null
  }
}

/** `content` formatted, or null when nothing can format it (invalid code included). Failures are asked again. */
function formatKotlin(app: string, path: string, content: string): Promise<string | null> {
  const key = viewKey(app, path, content)
  const known = useViews.getState().views[key]
  if (known !== undefined) return Promise.resolve(known)
  let answer = asking.get(key)
  if (!answer) {
    answer = requestFormat(app, path, content).then((formatted) => {
      asking.delete(key)
      return formatted === null ? null : remember(key, formatted)
    })
    asking.set(key, answer)
  }
  return answer
}

/** `source` as the Code tab shows it: formatted once the mount host has answered, the file itself until then. */
export function useFormattedSource(frameId: string, source: MountSource | null): MountSource | null {
  const content = source?.content
  const filePath = source?.filePath
  const app = source ? formatterApp(frameId, source.language, source.filePath) : null
  const view = useViews((s) =>
    app && filePath !== undefined && content !== undefined ? s.views[viewKey(app, filePath, content)] : undefined,
  )
  useEffect(() => {
    if (app && filePath !== undefined && content !== undefined) void formatKotlin(app, filePath, content)
  }, [app, filePath, content])

  return useMemo(() => {
    if (!source || view === undefined || view === source.content) return source
    const lines = (first: number, last: number) => mapLines(source.content, view, first, last)
    const range = source.highlightRange
    const [startLine, endLine] = range ? lines(range.startLine, range.endLine) : [0, 0]
    return {
      ...source,
      content: view,
      highlightLine: source.highlightLine === null ? null : lines(source.highlightLine, source.highlightLine)[0],
      highlightRange: range && { ...range, startLine, endLine },
    }
  }, [source, view])
}

/**
 * The file that `draft`, typed over `source`, stands for: only the statements changed in the draft go in, formatted,
 * and the rest stays byte for byte. `view` is what the draft was typed over. Null when no host formats this file, so
 * the draft goes as typed; with a host that cannot answer it goes as typed too.
 */
export function draftAsFile(
  frameId: string,
  { language, filePath, content }: MountSource,
  draft: string,
): Promise<{ file: string; view: string }> | null {
  const app = formatterApp(frameId, language, filePath)
  if (!app) return null
  return Promise.all([formatKotlin(app, filePath, content), formatKotlin(app, filePath, draft)]).then(
    ([view, formatted]) => {
      if (view === null) return { file: draft, view: content }
      const file = spliceFormatted(content, draft, formatted ?? draft)
      /* once the mount holds `file`, the editor goes on showing the draft, so nothing moves under the caret */
      if (file !== content) remember(viewKey(app, filePath, file), draft)
      return { file, view }
    },
  )
}
