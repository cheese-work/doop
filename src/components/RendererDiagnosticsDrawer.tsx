import { useState } from 'react'
import { useStore } from '../lib/store'
import { buildDiagnosticsBundle, formatDiagnosticLocation, type DiagnosticsEntry } from '../lib/rendererDiagnostics'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Note } from './ui/note'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet'

const TIMING_ROWS: Array<[label: string, key: keyof NonNullable<DiagnosticsEntry['telemetry']>, unit: string]> = [
  ['Sync', 'syncMs', 'ms'],
  ['PSI scan', 'psiScanMs', 'ms'],
  ['Compile', 'compileMs', 'ms'],
  ['Render', 'layoutlibRenderMs', 'ms'],
  ['Total reload', 'totalReloadMs', 'ms'],
  ['Heap', 'heapUsedMb', 'MB'],
]

function Timings({ entry }: { entry: DiagnosticsEntry }) {
  const t = entry.telemetry
  if (!t) return null
  return (
    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-caption" data-testid="renderer-diagnostics-timings">
      {TIMING_ROWS.map(([label, key, unit]) => (
        <div key={key} className="flex justify-between gap-2">
          <dt className="text-ink-faint">{label}</dt>
          <dd className="font-mono text-ink">{t[key] == null ? '–' : `${t[key]} ${unit}`}</dd>
        </div>
      ))}
      <div className="flex justify-between gap-2">
        <dt className="text-ink-faint">Cache</dt>
        <dd className="font-mono text-ink">{t.cacheHit ? 'hit' : 'miss'}</dd>
      </div>
      <div className="flex justify-between gap-2">
        <dt className="text-ink-faint">Conflicts</dt>
        <dd className="font-mono text-ink">{t.conflictCount}</dd>
      </div>
    </dl>
  )
}

function EntryCard({ entry }: { entry: DiagnosticsEntry }) {
  return (
    <li className="rounded-card border border-line bg-paper p-3" data-testid="renderer-diagnostics-entry">
      <div className="flex items-center gap-2">
        <Badge tone={entry.ok ? 'success' : 'accent'}>{entry.ok ? 'OK' : 'Failed'}</Badge>
        <span className="truncate text-label text-ink">{entry.previewId}</span>
        <span className="ml-auto text-caption text-ink-faint">{new Date(entry.at).toLocaleTimeString()}</span>
      </div>
      <p className="mt-1 break-all font-mono text-caption text-ink-soft" data-testid="renderer-diagnostics-trace">
        traceId: {entry.traceId ?? 'n/a'}
      </p>
      {entry.errorMessage && (
        <Note tone="error" size="sm" className="mt-2">
          {entry.errorMessage}
        </Note>
      )}
      {entry.errorSummary && (
        <p className="mt-2 text-caption text-ink-soft">
          {entry.errorSummary.category}: {entry.errorSummary.rootCause}
        </p>
      )}
      {entry.diagnostics.length > 0 && (
        <ul className="mt-2 grid gap-1" data-testid="renderer-diagnostics-errors">
          {entry.diagnostics.map((d, i) => (
            <li key={`${formatDiagnosticLocation(d)}-${i}`} className="text-caption">
              <span className="font-mono text-ink">{formatDiagnosticLocation(d)}</span>{' '}
              <span className="text-ink-faint">{d.severity}</span> <span className="text-ink-soft">{d.message}</span>
            </li>
          ))}
        </ul>
      )}
      <Timings entry={entry} />
    </li>
  )
}

/**
 * Right-hand drawer listing recent render timings and structured errors. Read-only over the store, so a render
 * failure never touches the canvas or any unsent comment draft.
 */
export function RendererDiagnosticsDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const entries = useStore((s) => s.rendererDiagnostics)
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle')

  const copyBundle = async () => {
    try {
      await navigator.clipboard.writeText(buildDiagnosticsBundle(entries))
      setCopied('done')
    } catch {
      setCopied('failed')
    }
  }

  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      {/* opened from the Connect dialog (z-60), so it sits above that dialog and its overlay */}
      <SheetContent side="right" data-testid="renderer-diagnostics-drawer" className="z-[70] overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Renderer diagnostics</SheetTitle>
          <SheetDescription>Recent renders, timings and errors from the external renderer.</SheetDescription>
        </SheetHeader>
        <div className="grid gap-3 px-4 pb-4">
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={entries.length === 0}
            data-testid="renderer-diagnostics-copy"
            onClick={() => void copyBundle()}
          >
            {copied === 'done' ? 'Copied' : copied === 'failed' ? 'Copy failed' : 'Copy diagnostic bundle'}
          </Button>
          {entries.length === 0 ? (
            <Note tone="muted" size="sm" data-testid="renderer-diagnostics-empty">
              No renders recorded yet.
            </Note>
          ) : (
            <ul className="grid gap-2">
              {entries.map((entry) => (
                <EntryCard key={`${entry.at}-${entry.previewId}`} entry={entry} />
              ))}
            </ul>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
