import { BarPill } from '../../components/TopBar'
import { useState, type FormEvent } from 'react'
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
  const connection = status.figma as { connected: boolean; refused: boolean } | undefined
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
      connected={!!connection?.connected && !connection.refused}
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
        {connection?.refused && <p role="alert">Figma refused this token. Generate a new one and replace it here.</p>}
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

type Choice = { id: string; name: string }
type ImportResult = { frames?: Choice[]; imported?: Choice[]; skipped?: number; fallbacks?: Choice[] }

export function FigmaBar({ canvasId, pageId, close }: { canvasId: string; pageId?: string; close: () => void }) {
  const [busy, setBusy] = useState(false)
  const [frames, setFrames] = useState<Choice[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [status, setStatus] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const url = new FormData(event.currentTarget).get('url')
    setBusy(true)
    try {
      const result = await req<ImportResult>(
        `/api/canvases/${canvasId}/figma`,
        json({
          url,
          pageId,
          frame_ids: selected.length ? selected : undefined,
        }),
      )
      const fallbacks = result.fallbacks?.map(({ name }) => name).join(', ')
      setStatus(
        result.frames
          ? ''
          : `Imported ${result.imported?.length ?? 0}. Skipped ${result.skipped ?? 0}.${fallbacks ? ` Used images for ${fallbacks}.` : ''}`,
      )
      setFrames((before) => result.frames ?? before.filter(({ id }) => !selected.includes(id)))
      setSelected([])
    } catch (error) {
      setStatus(errorText(error, 'Could not import from Figma.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <BarPill data-figma-import className="w-full min-w-0 gap-2">
      <form onSubmit={(event) => void submit(event)} className="flex min-w-0 flex-1 items-center gap-2">
        <Input
          aria-label="Figma link"
          placeholder="Figma link"
          className={frames.length ? 'max-sm:hidden' : undefined}
          required
          disabled={busy}
          name="url"
          onChange={() => {
            setFrames([])
            setSelected([])
          }}
        />
        <Button type="submit" size="sm" disabled={busy || (frames.length > 0 && !selected.length)}>
          {busy ? 'Importing…' : selected.length ? `Import ${selected.length}` : 'Import'}
        </Button>
      </form>
      <div
        aria-label="Choose up to 25 frames"
        className="flex min-w-0 max-w-1/2 gap-1 overflow-x-auto whitespace-nowrap"
      >
        {frames.map(({ id, name }) => (
          <Button
            key={id}
            size="sm"
            variant={selected.includes(id) ? 'default' : 'bare'}
            aria-pressed={selected.includes(id)}
            disabled={busy || (selected.length >= 25 && !selected.includes(id))}
            onClick={() =>
              setSelected((before) => (before.includes(id) ? before.filter((item) => item !== id) : [...before, id]))
            }
          >
            {name}
          </Button>
        ))}
      </div>
      <span role="status" title={status} className="min-w-0 max-w-1/4 overflow-x-auto whitespace-nowrap text-label">
        {status}
      </span>
      <Button variant="bare" size="sm" onClick={close}>
        Close
      </Button>
    </BarPill>
  )
}
