import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ThemeMode } from '../lib/api'
import type { ExternalRendererController } from '../lib/externalRendererController'
import { RendererDiagnosticsDrawer } from './RendererDiagnosticsDrawer'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Field } from './ui/field'
import { Modal, ModalActions, ModalLede, ModalSpacer, ModalTitle } from './ui/modal'
import { Note } from './ui/note'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'

const STATUS_LABELS: Record<string, string> = {
  idle: 'Ready',
  loading_catalog: 'Loading catalog…',
  connecting: 'Connecting…',
  connected: 'Connected',
  stale: 'Stale',
  error: 'Error',
  unavailable: 'Not configured',
}

export function ExternalRendererDialog({
  controller,
  canvasId,
  onClose,
}: {
  controller: ExternalRendererController
  canvasId: string
  onClose: () => void
}) {
  const snap = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot)
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)

  useEffect(() => {
    void controller.loadCatalog(canvasId)
  }, [controller, canvasId])

  const isConnected = snap.status === 'connected' || snap.status === 'stale'
  const statusTone =
    snap.status === 'connected'
      ? 'success'
      : snap.status === 'stale'
        ? 'banned'
        : snap.status === 'error'
          ? 'accent'
          : 'outline'

  return (
    <Modal size="md" onClose={onClose} data-testid="external-renderer-dialog">
      <div className="flex items-center gap-2 pr-8">
        <ModalTitle className="pr-0">Connect External Renderer</ModalTitle>
        <Badge tone={statusTone} data-testid="external-renderer-status-badge">
          {STATUS_LABELS[snap.status] ?? snap.status}
        </Badge>
      </div>
      <ModalLede>
        Choose a preview from the configured renderer catalog. Live source edits refresh the same frame automatically.
      </ModalLede>

      {snap.status === 'unavailable' ? (
        <div
          className="mt-4 rounded-card border border-line bg-paper p-3.5"
          data-testid="external-renderer-unavailable"
        >
          <Note tone="muted" size="sm">
            {snap.message ?? 'External renderer is not configured on this server.'}
          </Note>
        </div>
      ) : (
        <div className="mt-4 grid gap-3.5">
          <Field label="Preview" labelVariant="form">
            <Select
              value={snap.selectedPreviewId}
              disabled={snap.busy || snap.previews.length === 0}
              onValueChange={(value) => controller.setSelectedPreviewId(value)}
            >
              <SelectTrigger data-testid="external-renderer-preview-select" aria-label="External renderer preview">
                <SelectValue
                  placeholder={snap.status === 'loading_catalog' ? 'Loading previews…' : 'No previews available'}
                />
              </SelectTrigger>
              <SelectContent>
                {snap.previews.map((preview) => (
                  <SelectItem key={preview.previewId} value={preview.previewId}>
                    {preview.displayName} ({preview.composable})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <Field label="Theme" labelVariant="form">
            <div className="flex gap-2" role="radiogroup" aria-label="Preview theme mode">
              {(['light', 'dark'] as const).map((mode: ThemeMode) => {
                const selected = snap.themeMode === mode
                return (
                  <Button
                    key={mode}
                    type="button"
                    size="sm"
                    variant={selected ? 'primary' : 'ghost'}
                    className="flex-1"
                    role="radio"
                    aria-checked={selected}
                    disabled={snap.busy}
                    data-testid={`external-renderer-theme-${mode}`}
                    onClick={() => controller.setThemeMode(mode)}
                  >
                    {mode === 'light' ? 'Light' : 'Dark'}
                  </Button>
                )
              })}
            </div>
          </Field>

          {snap.message && (
            <Note tone={snap.status === 'error' ? 'error' : 'muted'} size="sm" data-testid="external-renderer-message">
              {snap.message}
            </Note>
          )}
        </div>
      )}

      <ModalActions>
        {isConnected && (
          <Button
            type="button"
            variant="danger"
            disabled={snap.busy}
            data-testid="external-renderer-disconnect-btn"
            onClick={() => controller.disconnect()}
          >
            Disconnect
          </Button>
        )}
        <ModalSpacer />
        <Button
          type="button"
          variant="ghost"
          data-testid="renderer-diagnostics-open-btn"
          onClick={() => setDiagnosticsOpen(true)}
        >
          Diagnostics
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Close
        </Button>
        {snap.status !== 'unavailable' && (
          <>
            <Button
              type="button"
              variant="default"
              disabled={snap.busy || snap.previews.length === 0}
              data-testid="external-renderer-sync-all-btn"
              onClick={() => void controller.syncAll(canvasId)}
            >
              {snap.previews.length > 0 ? `Sync All (${snap.previews.length})` : 'Sync All Previews'}
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={snap.busy || !snap.selectedPreviewId}
              data-testid="external-renderer-connect-btn"
              onClick={() => void controller.connect(canvasId)}
            >
              {snap.status === 'connecting' ? 'Connecting…' : isConnected ? 'Refresh' : 'Connect'}
            </Button>
          </>
        )}
      </ModalActions>
      <RendererDiagnosticsDrawer open={diagnosticsOpen} onClose={() => setDiagnosticsOpen(false)} />
    </Modal>
  )
}
