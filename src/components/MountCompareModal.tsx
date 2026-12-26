import { useEffect, useState } from 'react'
import type { Frame, MountComparison, MountShotSide } from '../../shared/types'
import { api, errorMessage } from '../lib/api'
import { timeAgo } from '../lib/time'
import { Button } from './ui/button'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import { useT } from '@/lib/i18n'

/** Before and after of a mounted screen, side by side, from the pictures browsers drew of it (RC-715). */
export function MountCompareModal({ frame, onClose }: { frame: Frame; onClose: () => void }) {
  const [state, setState] = useState<MountComparison | null>(null)
  const [error, setError] = useState<string | null>(null)
  const t = useT()

  useEffect(() => {
    let alive = true
    api
      .mountComparison(frame.id)
      .then((next) => alive && setState(next))
      .catch((err) => alive && setError(errorMessage(err, t('panels.compareFailed'))))
    return () => {
      alive = false
    }
  }, [frame.id, t])

  const side = (label: string, shot: MountShotSide | null) => (
    <figure className="min-w-0 flex-1">
      <figcaption className="mb-1.5 text-caption text-ink-soft">
        {label}
        {shot && ` · ${timeAgo(shot.takenAt)}`}
        {shot?.buildId && ` · ${shot.buildId.slice(0, 8)}`}
      </figcaption>
      {shot ? (
        <img
          className="max-h-[28vh] md:max-h-[55vh] w-full rounded-card border border-line bg-surface object-contain"
          src={`data:image/png;base64,${shot.png}`}
          alt={label}
        />
      ) : (
        <div className="rounded-card border border-dashed border-line p-6 text-center text-caption text-ink-faint">
          {t('panels.compareNoPicture')}
        </div>
      )}
    </figure>
  )

  return (
    <Modal open onClose={onClose}>
      <ModalTitle>{t('panels.compareTitle', { name: frame.name })}</ModalTitle>
      <ModalLede>{error ?? state?.change ?? state?.reason ?? t('common.loading')}</ModalLede>
      {state && (
        <>
          <div className="mt-3.5 flex flex-col gap-3 md:flex-row">
            {side(t('panels.compareBefore'), state.before)}
            {side(t('panels.compareAfter'), state.after)}
          </div>
          {state.change && state.reason && <p className="mt-2 text-caption text-ink-soft">{state.reason}</p>}
        </>
      )}
      <ModalActions>
        <Button variant="ghost" onClick={onClose}>
          {t('common.close')}
        </Button>
      </ModalActions>
    </Modal>
  )
}
