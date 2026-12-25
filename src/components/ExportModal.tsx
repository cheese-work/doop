import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Frame } from '../../shared/types'
import { readingOrder } from '../../shared/frameOrder'
import { MAX_PDF_FRAMES } from '../../shared/pdfLimits'
import { downloadFrameExport, downloadFramesPdf, isMountFrame, trySave } from '../lib/frameExport'
import { canEncodeWebp } from '../lib/imageEncode'
import { getMountSnapshotUrl, subscribeMountSnapshots } from '../lib/mountKeepAlive'
import { zipFrameImages, type BulkExport, type FrameNote } from '../lib/bulkExport'
import { setExportSettings, useExportSettings } from '../lib/exportSettings'
import { ExportOptions } from './ExportOptions'
import { Segmented, SegmentedItem } from './ui/segmented'
import { ImportStepHeader } from './ImportSources'
import { Button } from './ui/button'
import { FrameThumb } from './FramePreview'
import { Checkbox } from './ui/checkbox'
import { AppIcon } from './ui/brand-mark'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import { SelectionBar, SelectionBarAction } from './ui/selection-bar'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { trackExport } from '../lib/exportEvents'

export type ExportModalFormat = 'png' | 'webp' | 'pdf'

const LABEL: Record<ExportModalFormat, string> = { png: 'PNG', webp: 'WebP', pdf: 'PDF' }

/**
 * The one export dialog of many frames: the format first, then the frames as
 * a checklist (the canvas selection pre-checked, or every frame when nothing
 * is selected). PNG and WebP give one file for one frame and a ZIP for
 * several, a PDF binds a vector page per frame; all follow the reading order
 * the checklist shows. A single download and the PDF report in the canvas
 * toast; the ZIP keeps the modal open for progress and failures.
 */
export function ExportModal({
  frames,
  initialSelection,
  initialFormat = 'png',
  onClose,
}: {
  /** every frame on the current page, in layer order */
  frames: Frame[]
  /** frame ids checked when the modal opens; empty checks them all */
  initialSelection: string[]
  initialFormat?: ExportModalFormat
  onClose: () => void
}) {
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(initialSelection.length ? initialSelection : frames.map((frame) => frame.id)),
  )
  /* the PDF takes the checked frames in the listed order (re-sorting only
     the checked ones could regroup the rows) */
  const listed = readingOrder(frames)
  const chosen = listed.filter((frame) => selected.has(frame.id))
  /* the server refuses a longer PDF: keep the checklist open until it fits */
  const [format, setFormat] = useState<ExportModalFormat>(initialFormat)
  const [webp] = useState(canEncodeWebp)
  const pdf = format === 'pdf'
  const overPdfLimit = pdf && chosen.length > MAX_PDF_FRAMES
  /* the server prints the PDF and cannot run a live screen: say so before the download, not after */
  const liveInPdf = pdf && chosen.some(isMountFrame)
  const blocked = overPdfLimit || liveInPdf
  const settings = useExportSettings()
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [report, setReport] = useState<Pick<BulkExport, 'failed' | 'notes'> | null>(null)
  const abort = useRef<AbortController | null>(null)
  /* closing the modal gives up on the ZIP: no download after the person left */
  useEffect(() => () => abort.current?.abort(), [])
  const extra = chosen.length - MAX_PDF_FRAMES
  const t = useT()

  function toggle(frameId: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(frameId)) next.delete(frameId)
      else next.add(frameId)
      return next
    })
  }

  async function runZip(image: 'png' | 'webp') {
    const controller = new AbortController()
    abort.current = controller
    const total = chosen.length
    trackExport(image, total, 'export_modal')
    setReport(null)
    setProgress({ done: 0, total })
    const { zip, failed, notes } = await zipFrameImages(chosen, image, settings.scale, {
      signal: controller.signal,
      onProgress: (done) => setProgress({ done, total }),
    })
    if (controller.signal.aborted) return
    setProgress(null)
    if (zip && !trySave(zip, 'frames.zip')) {
      failed.push({ name: 'frames.zip', message: t('panels.exportSaveFailed', { name: 'frames.zip' }) })
    }
    if (failed.length || notes.length) setReport({ failed, notes })
    else onClose()
  }

  function run() {
    const [first] = chosen
    if (!first || blocked) return
    if (format !== 'pdf' && chosen.length > 1) return void runZip(format)
    trackExport(format, chosen.length, 'export_modal')
    if (format === 'pdf') void downloadFramesPdf(first.canvasId, chosen)
    else void downloadFrameExport(first, format, settings.scale)
    onClose()
  }

  if (!frames.length) {
    return (
      <Modal size="sm" onClose={onClose}>
        <ModalTitle>{t('panels.exportNothing')}</ModalTitle>
        <ModalLede>{t('panels.exportNothingLede')}</ModalLede>
        <ModalActions>
          <Button variant="ghost" onClick={onClose}>
            {t('common.close')}
          </Button>
        </ModalActions>
      </Modal>
    )
  }

  return (
    <Modal size="lg" onClose={onClose}>
      <ImportStepHeader
        icon={<AppIcon brand={format} size={40} />}
        title={t('panels.exportAsTitle', { label: LABEL[format] })}
        lede={t(pdf ? 'panels.exportPdfLede' : 'panels.exportImageLede')}
      />
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Segmented
          value={format}
          onValueChange={(next) => next && setFormat(next as ExportModalFormat)}
          disabled={!!progress}
          aria-label={t('panels.exportFormat')}
        >
          <SegmentedItem value="png">PNG</SegmentedItem>
          <SegmentedItem value="webp" disabled={!webp}>
            WebP
          </SegmentedItem>
          <SegmentedItem value="pdf">PDF</SegmentedItem>
        </Segmented>
        {!pdf && (
          <div className="w-32">
            <ExportOptions value={settings} onChange={setExportSettings} withFormat={false} />
          </div>
        )}
      </div>
      {!webp && <p className="mt-2 px-0.5 text-caption text-ink-faint">{t('panels.exportWebpUnsupported')}</p>}
      <SelectionBar
        className="mt-5"
        count={chosen.length}
        total={frames.length}
        actions={
          <>
            <SelectionBarAction onClick={() => setSelected(new Set(frames.map((frame) => frame.id)))}>
              {t('panels.exportSelectAll')}
            </SelectionBarAction>
            <SelectionBarAction onClick={() => setSelected(new Set())}>{t('panels.exportClear')}</SelectionBarAction>
          </>
        }
      />
      <div
        className="max-h-[calc(100dvh-390px)] overflow-y-auto rounded-panel bg-surface shadow-ring sm:max-h-[min(350px,calc(100vh-390px))]"
        role="group"
        aria-label={t('panels.exportFramesAria')}
      >
        {listed.map((frame) => (
          <label
            key={frame.id}
            className="relative grid min-h-[60px] cursor-pointer grid-cols-[20px_64px_minmax(0,1fr)] items-center gap-3 border-b border-line-soft px-4 py-2.5 transition-colors last:border-b-0 hover:bg-sub"
          >
            <Checkbox checked={selected.has(frame.id)} onChange={() => toggle(frame.id)} />
            <Thumb frame={frame} />
            <span className="min-w-0">
              <span className="block truncate text-copy font-medium text-ink">
                {frame.name || t('panels.exportUntitled')}
              </span>
              <span className="block font-mono text-caption text-ink-faint">
                {Math.round(frame.width)} × {Math.round(frame.height)}
              </span>
            </span>
          </label>
        ))}
      </div>
      <p className={cn('mt-2 px-0.5 text-caption', blocked ? 'text-accent-ink' : 'text-ink-faint')}>
        {overPdfLimit
          ? `${t('panels.exportPdfMax', { count: MAX_PDF_FRAMES })} ${t('panels.exportUncheck', { count: extra })}`
          : liveInPdf
            ? t('panels.exportPdfLive')
            : t(pdf ? 'panels.exportPdfHint' : 'panels.exportZipHint')}
      </p>
      <p className="mt-2 px-0.5 text-caption text-ink" role="status">
        {progress && t('panels.exportZipProgress', { done: progress.done + 1, total: progress.total })}
      </p>
      {report && (
        <div className="mt-1 max-h-32 overflow-y-auto px-0.5 text-caption" role="alert">
          <ReportList title={t('panels.exportZipFailed')} items={report.failed} className="text-accent-ink" />
          <ReportList title={t('panels.exportZipNotes')} items={report.notes} className="text-ink-soft" />
        </div>
      )}
      <ModalActions>
        <Button variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button variant="primary" disabled={!chosen.length || blocked || !!progress} onClick={run}>
          {pdf
            ? chosen.length > 1
              ? t('panels.exportDownloadPdfPages', { count: chosen.length })
              : t('panels.exportDownloadPdf')
            : chosen.length > 1
              ? t('panels.exportDownloadZip', { count: chosen.length, label: LABEL[format] })
              : t('panels.exportDownloadImage', { label: LABEL[format] })}
        </Button>
      </ModalActions>
    </Modal>
  )
}

/** A live screen's server render is blank, so its row shows the picture this browser holds of it. */
function Thumb({ frame }: { frame: Frame }) {
  const t = useT()
  const picture = useSyncExternalStore(subscribeMountSnapshots, () => getMountSnapshotUrl(frame.id))
  if (!isMountFrame(frame)) return <FrameThumb frameId={frame.id} />
  return <FrameThumb src={picture} empty={t('panels.exportNoPicture')} />
}

function ReportList({ title, items, className }: { title: string; items: FrameNote[]; className: string }) {
  if (!items.length) return null
  return (
    <div className={className}>
      <p className="font-medium">{title}</p>
      <ul>
        {items.map((item, index) => (
          <li key={index}>
            {item.name}: {item.message}
          </li>
        ))}
      </ul>
    </div>
  )
}
