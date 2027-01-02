import { useState } from 'react'
import type { Frame } from '../../shared/types'
import {
  downloadElementExport,
  downloadFrameExport,
  downloadFrameHtml,
  downloadFramesPdf,
  isMountFrame,
  type ElementTarget,
  type FrameExportFormat,
} from '../lib/frameExport'
import { setExportSettings, useExportSettings } from '../lib/exportSettings'
import { useStore } from '../lib/store'
import { ExportOptions } from './ExportOptions'
import { ExportModal } from './ExportModal'
import { canEncodeWebp } from '../lib/imageEncode'
import { AppIcon } from './ui/brand-mark'
import { Button } from './ui/button'
import { ChoiceList, ChoiceRow } from './ui/choice-list'
import { ImportIcon } from './ui/icons'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import { useT } from '@/lib/i18n'
import { trackExport } from '../lib/exportEvents'

/** A frame's own export, or one element's: the scale to render at, then
 *  its formats as a list, each row downloads. */
export function FrameExportModal({
  frame: shown,
  groupFrames,
  element,
  onClose,
}: {
  frame: Frame
  /** the selection the menu acts on; more than one opens the frame checklist */
  groupFrames?: Frame[]
  /** one element of the frame instead of the whole of it: no PDF */
  element?: ElementTarget
  onClose: () => void
}) {
  /* the live frame: the prop is a snapshot from the menu that opened us, and a
     Layers row hands over the copy it last drew, which a move leaves behind */
  const frame = useStore((s) => s.canvas?.frames.find((f) => f.id === shown.id)) ?? shown
  const t = useT()
  const settings = useExportSettings()
  const [webp] = useState(canEncodeWebp)

  /* the row picked is remembered as the format, so the Inspector's Export
     starts from it too */
  function download(format: FrameExportFormat) {
    /* the Inspector's picker has no WebP to start from */
    if (format !== 'webp') setExportSettings({ format })
    trackExport(format, 1, element ? 'element_menu' : 'frame_menu', element ? 'element' : 'frame')
    if (element) void downloadElementExport(frame, element, format, settings.scale)
    else void downloadFrameExport(frame, format, settings.scale)
    onClose()
  }

  function downloadPdf() {
    setExportSettings({ format: 'pdf' })
    trackExport('pdf', 1, 'frame_menu')
    void downloadFramesPdf(frame.canvasId, [frame])
    onClose()
  }

  /* a frame's source with no render behind it: no scale, and not a pick the
     Inspector's image export could start from */
  function downloadHtml() {
    trackExport('html', 1, 'frame_menu')
    downloadFrameHtml(frame)
    onClose()
  }

  /* several frames: the one dialog that zips them and binds them */
  if (!element && groupFrames && groupFrames.length > 1) {
    return <ExportModal frames={groupFrames} initialSelection={[]} onClose={onClose} />
  }

  const downloadMark = <ImportIcon size="rail" />
  return (
    <Modal size="sm" onClose={onClose}>
      <ModalTitle className="break-words">
        {t('panels.frameExportTitle', { name: element?.name ?? frame.name })}
      </ModalTitle>
      <ModalLede>{element ? t('panels.elementExportLede') : t('panels.frameExportLede')}</ModalLede>
      <div className="mt-5">
        <ExportOptions value={settings} onChange={setExportSettings} withFormat={false} />
      </div>
      <ChoiceList className="mt-3">
        <ChoiceRow
          icon={<AppIcon brand="png" />}
          title={t('panels.frameExportPng')}
          description={t('panels.frameExportPngHint')}
          trailing={downloadMark}
          onClick={() => download('png')}
        />
        <ChoiceRow
          icon={<AppIcon brand="jpg" />}
          title={t('panels.frameExportJpg')}
          description={t('panels.frameExportJpgHint')}
          trailing={downloadMark}
          onClick={() => download('jpg')}
        />
        {webp && (
          <ChoiceRow
            icon={<AppIcon brand="webp" />}
            title={t('panels.frameExportWebp')}
            description={t('panels.frameExportWebpHint')}
            trailing={downloadMark}
            onClick={() => download('webp')}
          />
        )}
        <ChoiceRow
          icon={<AppIcon brand="svg" />}
          title={t('panels.frameExportSvg')}
          description={t('panels.frameExportSvgHint')}
          trailing={downloadMark}
          onClick={() => download('svg')}
        />
        {!element && !isMountFrame(frame) && (
          <ChoiceRow
            icon={<AppIcon brand="pdf" />}
            title={t('panels.exportDownloadPdf')}
            description={t('panels.frameExportPdfHint')}
            trailing={downloadMark}
            onClick={downloadPdf}
          />
        )}
        {!element && (
          <ChoiceRow
            icon={<AppIcon brand="html" />}
            title={t('panels.frameExportHtml')}
            description={t('panels.frameExportHtmlHint')}
            trailing={downloadMark}
            onClick={downloadHtml}
          />
        )}
      </ChoiceList>
      <ModalActions>
        <Button variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
      </ModalActions>
    </Modal>
  )
}
