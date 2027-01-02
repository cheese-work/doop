import { AskPictures } from './AskPictures'
import { useState } from 'react'
import { req } from '../lib/api'
import { useStore } from '../lib/store'
import type { AskPair } from '../lib/askCrops'
import { Button } from './ui/button'

export const picturesPath = (canvas: string, id: string) => `/api/canvases/${canvas}/cards/${id}/pictures`

export function comparisonBounds(pair: AskPair) {
  const a = pair.before.bounds,
    b = pair.after.bounds
  const left = Math.min(a.x, b.x),
    top = Math.min(a.y, b.y)
  return {
    left,
    top,
    width: Math.max(a.x + a.width, b.x + b.width) - left,
    height: Math.max(a.y + a.height, b.y + b.height) - top,
  }
}

export function backFromAsk() {
  const s = useStore.getState()
  if (!s.askCompare) return
  const { page, view } = s.askCompare
  useStore.setState({ askCompare: undefined })
  s.restoreCanvasView(page, view)
}

export function SavedAsk({ id, current }: { id: string; current?: AskPair }) {
  const task = useStore((s) => s.tasks.find((t) => t.id === id))
  const canvas = useStore((s) => s.canvas?.id)
  const comparing = useStore((s) => s.askCompare)
  const [opened] = useState(() => Date.now())
  const [saved, setSaved] = useState<AskPair | null>()
  const frameId = task?.scope?.frameId
  const pair = current ?? saved
  if (!frameId || !task?.scope?.selector || task.scope.additionalTargets?.length || !task.endedAt || !canvas)
    return null
  if (comparing) return null
  if (saved === null || opened - task.endedAt >= 30 * 86400000) return <p>Pictures missing or expired</p>
  if (!pair)
    return (
      <Button
        variant="bare"
        onClick={() => void req<AskPair>(picturesPath(canvas, id)).then(setSaved, () => setSaved(null))}
      >
        View change
      </Button>
    )
  function compare() {
    const s = useStore.getState()
    if (!frameId || !pair || !s.activePageId || !s.canvas?.frames.some((f) => f.id === frameId)) return setSaved(null)
    useStore.setState({ askCompare: { frameId, pair, page: s.activePageId, view: s.viewport } })
    s.requestFlyTo(frameId)
  }
  return (
    <div data-ask-pictures className="max-md:flex max-md:items-center max-md:gap-2">
      <div className="min-w-0 flex-1">
        <AskPictures pair={pair} />
      </div>
      <Button variant="primary" className="mt-2 max-md:h-11 max-md:whitespace-normal max-md:w-24" onClick={compare}>
        Compare on canvas
      </Button>
    </div>
  )
}
