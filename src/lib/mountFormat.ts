/**
 * The Code tab's Kotlin laid out as Android Studio's Reformat Code would (RC-524). The mount host formats
 * (`POST /api/mounts/format`); only the view changes until Apply, which writes the changed statements alone
 * into the original file.
 */
import { useEffect, useMemo, useState } from 'react'
import { isKotlinLanguage } from '../../shared/kotlinSyntax'
import { mapLines, sameCode, spliceFormatted } from '../../shared/kotlinSplice'
import { mountAppSlug } from './mountBuild'
import { mountSourceKey, useMountDrafts } from './mountDrafts'
import { applyMountSource, type MountSource } from './neutralMountBridge'
import { useStore } from './store'

const FORMAT_TIMEOUT_MS = 30_000
const MAX_CACHED = 20
const cache = new Map<string, Promise<string | null>>()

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
  const key = JSON.stringify([app, path, content])
  let answer = cache.get(key)
  if (!answer) {
    answer = requestFormat(app, path, content)
    cache.set(key, answer)
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!)
    void answer.then((formatted) => formatted ?? cache.delete(key))
  }
  return answer
}

/** `source` as the Code tab shows it: formatted once the mount host has answered, the file itself until then. */
export function useFormattedSource(frameId: string, source: MountSource | null): MountSource | null {
  const [done, setDone] = useState<{ of: string; content: string } | null>(null)
  const original = source?.content
  const filePath = source?.filePath
  const language = source?.language
  useEffect(() => {
    if (original === undefined || filePath === undefined || language === undefined) return
    const app = formatterApp(frameId, language, filePath)
    if (!app) return
    let stale = false
    void formatKotlin(app, filePath, original).then((content) => {
      if (!stale && content !== null) setDone({ of: original, content })
    })
    return () => {
      stale = true
    }
  }, [frameId, original, filePath, language])

  return useMemo(() => {
    if (!source || done?.of !== source.content || done.content === source.content) return source
    const lines = (first: number, last: number) => mapLines(source.content, done.content, first, last)
    const range = source.highlightRange
    const [startLine, endLine] = range ? lines(range.startLine, range.endLine) : [0, 0]
    return {
      ...source,
      content: done.content,
      highlightLine: source.highlightLine === null ? null : lines(source.highlightLine, source.highlightLine)[0],
      highlightRange: range && { ...range, startLine, endLine },
    }
  }, [source, done])
}

/**
 * Apply the draft. Over a formatted view, only the statements edited there go into the file, formatted; the rest of
 * it stays byte for byte. With no formatter the draft is sent as typed.
 */
export async function applyFormattedSource(frameId: string): Promise<void> {
  const source = useStore.getState().mountFrames[frameId]?.source
  if (!source || source.readOnly) return
  const { filePath, language, content, sha256 } = source
  const key = mountSourceKey(frameId, filePath)
  const draft = useMountDrafts.getState().sources[key]
  if (draft === undefined) return
  const app = formatterApp(frameId, language, filePath)
  if (!app) {
    applyMountSource(frameId, draft)
    return
  }

  const patch = useStore.getState().patchMountFrame
  patch(frameId, { sourceStatus: 'applying', sourceMessage: null, sourceDiff: null })
  const [view, formatted] = await Promise.all([
    formatKotlin(app, filePath, content),
    formatKotlin(app, filePath, draft),
  ])
  /* the file or the draft moved on while the host was formatting: send nothing */
  const now = useStore.getState().mountFrames[frameId]?.source
  if (now?.filePath !== filePath || now.sha256 !== sha256 || useMountDrafts.getState().sources[key] !== draft) {
    patch(frameId, { sourceStatus: 'idle' })
    return
  }
  const next = view === null ? draft : spliceFormatted(content, draft, formatted ?? draft)
  if (next === content) {
    useMountDrafts.getState().clearSourceDraft(frameId, filePath)
    patch(frameId, { sourceStatus: 'idle' })
    return
  }
  useMountDrafts.getState().setSourceDraft(frameId, filePath, next)
  applyMountSource(frameId, next)
}
