import { useState } from 'react'
import { addToVibe, canAddToVibe, vibeDesktopLink } from '../lib/vibeConnection'
import { isDesktopShell } from '../lib/shell'
import { posthog } from '../lib/posthog'
import { Button } from './ui/button'
import { CodeBlock } from './ui/code-block'
import { InstallBlock } from './ui/install-block'
import { useT } from '../lib/i18n'

export function VibeInstall({ mcpUrl, canvasId }: { mcpUrl: string; canvasId?: string }) {
  const t = useT()
  const [state, setState] = useState<'idle' | 'adding' | 'added'>('idle')
  const [error, setError] = useState('')

  async function connect() {
    setState('adding')
    setError('')
    try {
      await addToVibe()
      setState('added')
      posthog.capture('vibe_connection_configured')
    } catch (err) {
      setState('idle')
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const manual = (
    <>
      <p>{t('workspace.vibeManual')}</p>
      <CodeBlock text={`vibe mcp add doop --url ${mcpUrl}`} className="mt-2" />
    </>
  )

  if (canAddToVibe()) {
    return (
      <InstallBlock
        action={
          <Button variant="solid" disabled={state !== 'idle'} onClick={() => void connect()}>
            {state === 'adding'
              ? t('workspace.vibeAdding')
              : state === 'added'
                ? t('workspace.vibeAdded')
                : t('workspace.vibeAdd')}
          </Button>
        }
        status={state === 'added' && t('workspace.vibeConfigured')}
        error={error}
        manual={manual}
      />
    )
  }
  if (isDesktopShell()) {
    return <InstallBlock action={<p>{t('workspace.vibeUpdateDesktop')}</p>} manual={manual} />
  }
  return (
    <InstallBlock
      action={
        <Button asChild variant="solid">
          <a
            href={vibeDesktopLink(new URL(mcpUrl).origin, canvasId)}
            onClick={() => posthog.capture('vibe_desktop_setup_opened')}
          >
            {t('workspace.openDesktop')}
          </a>
        </Button>
      }
      status={t('workspace.vibeNeedsDesktop')}
      manual={manual}
    />
  )
}
