import { useEffect, useState } from 'react'
import { api, ApiError, type GithubConnectionInfo, type InstallationAccount, type RepoManifest } from '../../lib/api'
import { AppIcon } from '../ui/brand-mark'
import { ImportStepFooter, ImportStepHeader } from '../ImportSources'
import { posthog } from '../../lib/posthog'
import { Button } from '../ui/button'
import { XIcon } from '../ui/icons'
import { MetaLine } from '../ui/tile'
import { ChoiceList, ChoiceRow } from '../ui/choice-list'
import { Input } from '../ui/input'
import { Field } from '../ui/field'
import { GithubRepoPicker } from '../GithubRepoPicker'
import { t as translate, useT } from '../../lib/i18n'
import { errorNoteCls } from './notes'

/* GitHub as an import source: one click installs the doop GitHub App on the
   repos you pick and you land back here on a repo picker — no tokens to
   copy. Pasting a fine-grained PAT stays as the fallback when the app isn't
   configured (self-hosters) or someone prefers it. Credentials stay on the
   server either way — this section only ever sees connection metadata.
   Same durable-access rule as sync keys. */
export function GithubSection({
  canvasId,
  installPass,
  installError,
  onReview,
  onBack,
}: {
  canvasId: string
  installPass: string | null
  installError: string | null
  onReview: (connection: GithubConnectionInfo, manifest: RepoManifest) => void
  onBack: () => void
}) {
  const t = useT()
  const [connections, setConnections] = useState<GithubConnectionInfo[] | null>(null)
  const [appEnabled, setAppEnabled] = useState(false)
  /* env vars the server lacks when the App is off — said out loud, so the token form reads as the way forward */
  const [appGaps, setAppGaps] = useState<string[]>([])
  const [showTokenForm, setShowTokenForm] = useState(false)
  const [accounts, setAccounts] = useState<InstallationAccount[] | null>(null)
  const [repo, setRepo] = useState('')
  const [token, setToken] = useState('')
  /* 'connecting', or the id of the connection being opened */
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(installError)
  const [forbidden, setForbidden] = useState(false)
  const [pass, setPass] = useState<string | null>(null)
  const [remembered, setRemembered] = useState(false)

  /* a remembered sign-in gives the list straight away; otherwise the pass
     GitHub's redirect brought back, if this is that visit */
  useEffect(() => {
    api
      .resumeGithub(canvasId)
      .then((r) => {
        setRemembered(r.remembered)
        setPass(r.pass ?? installPass)
      })
      .catch(() => setPass(installPass))
  }, [canvasId, installPass])

  useEffect(() => {
    api
      .listGithubConnections(canvasId)
      .then(setConnections)
      .catch((e) => {
        if (e instanceof ApiError && e.status === 403) setForbidden(true)
        setConnections([])
      })
    api
      .githubAppInfo()
      .then((info) => {
        setAppEnabled(info.enabled)
        setAppGaps(info.enabled ? [] : [...(info.missing ?? []), ...(info.invalid ?? [])])
      })
      .catch(() => setAppEnabled(false))
  }, [canvasId])

  /* swap the pass for the repo list */
  useEffect(() => {
    if (!pass) return
    let current = true
    api
      .listInstallationRepos(canvasId, pass)
      .then((result) => {
        if (current) setAccounts(result)
      })
      .catch((e) => {
        if (current) failed(e, translate('canvas.errListRepos'))
      })
    return () => {
      current = false
    }
  }, [canvasId, pass])

  function forgetGithub() {
    api
      .forgetGithubLogin()
      .then(() => {
        setRemembered(false)
        setPass(null)
        setAccounts(null)
      })
      .catch((e) => failed(e, t('canvas.errDisconnectGithub')))
  }

  function failed(caught: unknown, fallback: string) {
    setError(caught instanceof ApiError ? String(caught.body.error ?? fallback) : fallback)
    setBusy(null)
  }

  async function startInstall() {
    if (busy) return
    setBusy('connecting')
    setError(null)
    try {
      const { url } = await api.startGithubInstall(canvasId)
      posthog.capture('github_app_install_started')
      location.href = url
    } catch (e) {
      failed(e, t('canvas.errStartInstall'))
    }
  }

  /* connect, then straight on to the screens; the server hands back the
     existing connection (with the new credential) when this canvas already
     has the repo on that branch, so it replaces its row instead of adding one */
  async function connectAndAnalyze(
    body: { repo: string; pass: string } | { repo: string; token: string },
    via: 'app' | 'token',
  ) {
    setBusy('connecting')
    setError(null)
    let conn: GithubConnectionInfo
    try {
      conn = await api.connectGithub(canvasId, body)
      setConnections((c) => [conn, ...(c ?? []).filter((x) => x.id !== conn.id)])
      posthog.capture('github_repo_connected', { via })
    } catch (e) {
      failed(e, t('canvas.errConnectRepo'))
      return false
    }
    await runAnalysis(conn)
    return true
  }

  async function connectInstalledRepo(fullName: string) {
    if (busy || !pass) return
    await connectAndAnalyze({ repo: fullName, pass }, 'app')
  }

  async function connectRepo() {
    if (busy || !repo.trim() || !token.trim()) return
    if (await connectAndAnalyze({ repo: repo.trim(), token: token.trim() }, 'token')) {
      setRepo('')
      setToken('')
    }
  }

  function analyze(conn: GithubConnectionInfo) {
    if (busy) return
    void runAnalysis(conn)
  }

  /* a connected repo goes straight on to its screens: connecting is only
     ever done to import, so there is no second click for it */
  async function runAnalysis(conn: GithubConnectionInfo) {
    setBusy(conn.id)
    setError(null)
    try {
      const manifest = await api.analyzeGithub(canvasId, conn.id)
      posthog.capture('github_screens_found', {
        screen_count: manifest.screens.length,
        framework: manifest.framework,
      })
      setBusy(null)
      onReview(conn, manifest)
    } catch (e) {
      failed(e, t('canvas.errAnalysis'))
    }
  }

  function disconnect(connId: string) {
    api.deleteGithubConnection(canvasId, connId).catch(console.error)
    setConnections((c) => c?.filter((x) => x.id !== connId) ?? null)
  }

  if (forbidden) {
    return (
      <>
        <ImportStepHeader
          icon={<AppIcon brand="github" size={40} />}
          title={t('canvas.githubTitle')}
          lede={t('canvas.githubForbidden')}
        />
        <ImportStepFooter onBack={onBack} />
      </>
    )
  }
  return (
    <>
      <ImportStepHeader
        icon={<AppIcon brand="github" size={40} />}
        title={t('canvas.githubTitle')}
        lede={t('canvas.githubLede')}
      />
      <div className="mt-[22px] flex flex-col gap-2.5">
        {!!connections?.length && (
          <div className="flex flex-col gap-1.5">
            <span className="text-caption text-ink-faint">{t('canvas.connectedRepos')}</span>
            <ChoiceList>
              {connections.map((conn) => (
                <ChoiceRow
                  key={conn.id}
                  icon={<AppIcon brand="github" size={32} />}
                  title={
                    <>
                      {conn.repo}
                      <span className="font-normal text-ink-faint">@{conn.branch}</span>
                    </>
                  }
                  description={
                    busy === conn.id ? (
                      t('canvas.analyzing')
                    ) : (
                      <MetaLine className="text-label">
                        {!!conn.frames && <span>{t('canvas.screens', { count: conn.frames })}</span>}
                        <span>{t('canvas.pickScreens')}</span>
                      </MetaLine>
                    )
                  }
                  disabled={!!busy}
                  onClick={() => analyze(conn)}
                  action={
                    <Button
                      variant="bare"
                      size="icon-sm"
                      className="hover:bg-accent-ink/10 hover:text-accent-ink"
                      disabled={!!busy}
                      title={t('canvas.disconnectRepo')}
                      aria-label={t('canvas.disconnectRepo')}
                      onClick={() => disconnect(conn.id)}
                    >
                      <XIcon size={14} />
                    </Button>
                  }
                />
              ))}
            </ChoiceList>
          </div>
        )}
        {accounts && (
          <GithubRepoPicker
            canvasId={canvasId}
            accounts={accounts}
            connected={connections?.map((c) => c.repo) ?? []}
            busy={!!busy}
            onConnect={connectInstalledRepo}
            onRefresh={startInstall}
          />
        )}
        {remembered && (
          <Button
            variant="bare"
            size="inline"
            className="self-start text-ink-faint"
            disabled={!!busy}
            onClick={forgetGithub}
          >
            {t('canvas.disconnectGithub')}
          </Button>
        )}
        {appEnabled && !accounts && (
          <Button variant="primary" className="justify-center self-start" disabled={!!busy} onClick={startInstall}>
            {busy === 'connecting' ? t('canvas.openingGithub') : t('canvas.connectGithub')}
          </Button>
        )}
        {appEnabled && !showTokenForm && (
          <Button
            variant="bare"
            size="inline"
            className="self-start text-ink-faint"
            onClick={() => setShowTokenForm(true)}
          >
            {t('canvas.pasteToken')}
          </Button>
        )}
        {!appEnabled && appGaps.length > 0 && (
          <p className="text-body text-ink-faint" data-testid="github-app-unavailable">
            {t('canvas.githubAppUnavailable', { vars: appGaps.join(', ') })}
          </p>
        )}
        {(!appEnabled || showTokenForm) && (
          <div className="flex flex-col gap-2">
            <Field label={t('canvas.repoUrlLabel')} labelVariant="form" htmlFor="github-repo-url">
              <Input
                id="github-repo-url"
                variant="well"
                className="font-mono text-label"
                placeholder={t('canvas.repoPlaceholder')}
                value={repo}
                disabled={!!busy}
                onChange={(e) => {
                  setRepo(e.target.value)
                  setError(null)
                }}
              />
            </Field>
            <Field label={t('canvas.tokenLabel')} labelVariant="form" htmlFor="github-token">
              <Input
                id="github-token"
                variant="well"
                className="font-mono text-label"
                type="password"
                placeholder={t('canvas.tokenPlaceholder')}
                value={token}
                disabled={!!busy}
                onChange={(e) => {
                  setToken(e.target.value)
                  setError(null)
                }}
                onKeyDown={(e) => e.key === 'Enter' && connectRepo()}
              />
            </Field>
            <Button
              variant="primary"
              className="justify-center self-start"
              disabled={!!busy || !repo.trim() || !token.trim()}
              onClick={connectRepo}
            >
              {busy === 'connecting' ? t('canvas.connecting') : t('canvas.connect')}
            </Button>
          </div>
        )}
        {error && <p className={errorNoteCls}>{error}</p>}
      </div>
      <ImportStepFooter
        note={appEnabled ? t('canvas.githubNoteApp') : t('canvas.githubNoteToken')}
        onBack={onBack}
        backDisabled={!!busy}
      />
    </>
  )
}
