import type { FigmaJobResult } from '../../../shared/figmaJobs.ts'
import { BarPill } from '../../components/TopBar'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { ApiError, req, type IntegrationsStatus } from '../../lib/api'
import { IntegrationCard } from '../ui'

const settings = 'https://www.figma.com/settings'
const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) })
const errorText = (error: unknown, fallback: string) =>
  error instanceof ApiError && typeof error.body.error === 'string' ? error.body.error : fallback

export function FigmaCard({
  status,
  setStatus,
}: {
  status: IntegrationsStatus
  setStatus: (value: IntegrationsStatus) => void
}) {
  const connection = status.figma as { connected: boolean; refused: boolean; expired?: boolean } | undefined
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    const form = event?.currentTarget
    const token = form && new FormData(form).get('token')
    form?.reset()
    setBusy(true)
    setError('')
    try {
      setStatus(
        await req<IntegrationsStatus>(
          `/api/integrations/figma${form ? '/token' : ''}`,
          form ? json({ token }) : { method: 'DELETE' },
        ),
      )
    } catch (failure) {
      setError(errorText(failure, 'Could not update the Figma connection.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <IntegrationCard
      tile={null}
      name="Figma"
      detail="Read Figma Design files"
      connected={!!connection?.connected && !connection.refused && !connection.expired}
      footnote=""
      actions={
        connection?.connected && (
          <Button variant="bare" size="sm" disabled={busy} onClick={() => void save()}>
            Disconnect
          </Button>
        )
      }
    >
      <form onSubmit={(event) => void save(event)} className="grid gap-2">
        <p className="text-label">
          In{' '}
          <a href={settings} target="_blank" rel="noreferrer" className="underline">
            Figma Settings
          </a>
          , open Security and generate a personal access token with <code>file_content:read</code> and{' '}
          <code>current_user:read</code>.
        </p>
        {(connection?.expired || connection?.refused) && (
          <p role="alert">
            {connection.expired ? 'Your stored Figma token expired.' : 'Figma refused your stored token.'} Generate a
            new one in Figma Settings, paste it here and choose Replace token.
          </p>
        )}
        <Input
          type="password"
          name="token"
          aria-label="Figma personal access token"
          autoComplete="off"
          data-ph-no-capture
          required
          disabled={busy}
        />
        <Button type="submit" size="sm" disabled={busy}>
          {connection?.connected ? 'Replace token' : 'Connect Figma'}
        </Button>
        {error && <p role="alert">{error}</p>}
      </form>
    </IntegrationCard>
  )
}

type ImportStatus = { message: string; title?: string }
const offlineStatus: ImportStatus = {
  title: 'Offline',
  message: 'Reconnect to the internet, then retry this import.',
}

function importFailure(error: unknown): ImportStatus {
  if (!navigator.onLine) return offlineStatus
  const message = errorText(error, 'Could not import from Figma.')
  const recovery = error instanceof ApiError ? error.body.recovery : undefined
  if (recovery === 'reconnect') return { title: 'Reconnect Figma', message }
  if (recovery === 'access_denied') return { title: 'Access denied', message }
  return { message }
}

export function FigmaBar({
  canvasId,
  pageId,
  open,
  onOpenChange,
}: {
  canvasId: string
  pageId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => input.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [open])
  const [busy, setBusy] = useState(false)
  const [job, setJob] = useState<FigmaJobResult | null>(null)
  const [failure, setFailure] = useState<ImportStatus | null>(null)
  const endpoint = `/api/canvases/${canvasId}/figma`
  const failed = job?.frames.filter((frame) => frame.state === 'failed') ?? []
  const skipped = job?.frames.filter((frame) => frame.state === 'existing').length ?? 0
  const progress =
    job?.total == null ? 'Preparing Figma import…' : `${job.frames.length - failed.length} of ${job.total} imported`
  let receipt = `${progress}${failed.length ? `, ${failed.length} failed` : ''}`
  if (job?.state === 'done' && job.total === 0) receipt = 'No importable frames found. Skipped 0.'
  else if (job?.state === 'done' && job.total === skipped)
    receipt = `All frames are already imported. Skipped ${skipped}.`
  const status =
    failure ??
    (job && {
      title: job.recovery ? (job.recovery === 'reconnect' ? 'Reconnect Figma' : 'Access denied') : undefined,
      message: job.retryAt
        ? `${progress}. Resuming at ${new Date(job.retryAt).toLocaleTimeString()}.`
        : (job.error ?? receipt),
    })
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const result = await req<FigmaJobResult | null>(`${endpoint}/jobs`)
        if (active && (result === null || Array.isArray(result.frames))) setJob(result)
      } catch {
        // The next refresh recovers the receipt after reconnecting.
      }
      if (active) timer = setTimeout(refresh, 1000)
    }
    void refresh()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [endpoint])
  async function importRequest(path: string, data: object) {
    setBusy(true)
    setFailure(null)
    try {
      setJob(await req<FigmaJobResult>(path, json(data)))
    } catch (error) {
      setFailure(importFailure(error))
    } finally {
      setBusy(false)
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!navigator.onLine) {
      setFailure(offlineStatus)
      return
    }
    await importRequest(endpoint, { url, pageId })
  }
  if (!open && !busy && !status) return null
  return (
    <div className="pointer-events-none! absolute inset-x-0 top-full flex flex-col items-start">
      {(busy || status) && (
        <BarPill
          data-figma-job
          className="pointer-events-auto mx-3 h-auto min-h-9 max-w-[calc(100%-1.5rem)] gap-2 px-3 py-1"
        >
          <span role="status" className="min-w-0 text-label">
            {busy ? 'Importing from Figma…' : (status?.title ?? status?.message)}
          </span>
          {!open && (
            <Button variant="bare" size="sm" onClick={() => onOpenChange(true)}>
              View import
            </Button>
          )}
        </BarPill>
      )}
      {open && (
        <section
          data-figma-import
          aria-label="Import from Figma"
          className="pointer-events-auto w-full border-y border-line-soft bg-surface"
        >
          <div className="mx-auto grid max-h-[60dvh] max-w-5xl gap-3 overflow-y-auto px-3.5 py-4 md:px-6">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-heading font-semibold text-ink">Import from Figma</h2>
                <p className="mt-1 text-copy text-ink-soft">Paste a link to a frame, section, page or file.</p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                Close
              </Button>
            </div>
            <a href="/integrations" target="_blank" rel="noreferrer" className="w-fit text-label underline">
              Manage Figma connection
            </a>
            {!busy && status?.title && <p className="text-copy text-ink-soft">{status.message}</p>}
            <form onSubmit={(event) => void submit(event)} className="grid gap-3">
              <label className="grid max-w-2xl gap-1 text-copy">
                Figma link
                <Input
                  ref={input}
                  placeholder="https://www.figma.com/design/…"
                  required
                  disabled={busy}
                  value={url}
                  onChange={(event) => {
                    setUrl(event.target.value)
                    setFailure(null)
                  }}
                />
              </label>
              <Button type="submit" variant="primary" className="md:justify-self-start" disabled={busy}>
                {busy ? 'Importing…' : 'Import'}
              </Button>
            </form>
            {job && (job.state === 'paused' || (job.state === 'done' && failed.length > 0)) && (
              <Button
                size="sm"
                variant="default"
                disabled={busy}
                onClick={() => void importRequest(`${endpoint}/jobs?id=${job.id}`, {})}
              >
                Retry
              </Button>
            )}
            {job?.frames
              .filter((frame) => frame.error || frame.fallbacks?.length)
              .map((frame) => (
                <p key={frame.figmaId} className="text-copy">
                  {frame.name} · {frame.error ?? `Images: ${frame.fallbacks?.join(', ')}`}
                </p>
              ))}
          </div>
        </section>
      )}
    </div>
  )
}
