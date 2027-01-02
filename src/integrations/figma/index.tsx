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
