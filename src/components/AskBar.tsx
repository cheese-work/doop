import { Textarea } from './ui/textarea'
import { captureAsk, type AskCrop, type AskPair } from '../lib/askCrops'
import { useState, useEffect } from 'react'
import { backFromAsk, picturesPath, SavedAsk } from './SavedAsk'
import { api, req } from '../lib/api'
import { useStore } from '../lib/store'
import { findMountNode, parseMountNodeId } from '../lib/neutralMountBridge'
import { buildLayerTree, findLayer, layerName } from '../lib/layers'
import { sendPrompt } from './PromptBar'
import { Button } from './ui/button'
import type { AgentTask } from '../../shared/types'

export function AskBar({ canvasId, hidden }: { canvasId: string; hidden: boolean }) {
  const pick = useStore((s) => (s.selectedElements.length <= 1 && s.selectedIds.length <= 1 ? s.selectedElement : null))
  const frame = useStore((s) => s.canvas?.frames.find((f) => f.id === pick?.frameId))
  const nodes = useStore((s) => pick && s.mountFrames[pick.frameId]?.nodes)
  const connected = useStore((s) => s.connected)
  const [sent, setSent] = useState<{ card: AgentTask; label: string; before?: AskCrop }>()
  const live = useStore((s) => sent && s.tasks.find((t) => t.id === sent.card.id))
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const card = live ?? sent?.card
  const [result, setResult] = useState<{ id: string; pair: AskPair | null }>()
  const pair = !sent?.before || !card?.askRender ? null : result?.id === card.id ? result.pair : undefined
  useEffect(() => {
    if (!card?.endedAt || card.failedAt || !sent?.before || !card.askRender || !card.scope || result?.id === card.id)
      return
    let active = true
    const before = sent.before
    void captureAsk(card.scope, card.askRender).then(
      (after) => {
        const pair = { before, after }
        void req(picturesPath(canvasId, card.id), { method: 'POST', body: JSON.stringify(pair) }).catch(() => {
          if (active) setError('Pictures could not be saved.')
        })
        if (active) setResult({ id: card.id, pair })
      },
      () => {
        if (active) setResult({ id: card.id, pair: null })
      },
    )
    return () => {
      active = false
    }
  }, [card, sent, result, canvasId])
  const comparing = useStore((s) => s.askCompare)
  if (comparing)
    return (
      <Button
        className="max-lg:absolute max-lg:left-2 max-lg:top-14 max-lg:h-11"
        aria-label="Back from comparison"
        onClick={backFromAsk}
      >
        ← Back · Before and after
      </Button>
    )
  if (hidden || (!sent && (!pick || !frame))) return null
  const layer = pick && frame && !nodes && findLayer(buildLayerTree(frame.html), pick.selector)
  const label =
    sent?.label ??
    (nodes && pick
      ? findMountNode(nodes, parseMountNodeId(pick.selector))?.name
      : layer
        ? layerName(layer)
        : undefined) ??
    frame?.name ??
    'Selection'
  const disabled = busy || !connected || !text.trim()
  async function submit() {
    if (!pick || disabled) return
    setBusy(true)
    setError('')
    const before = await captureAsk(pick).catch(() => undefined)
    const result = await sendPrompt({
      canvasId,
      text: text.trim(),
      files: [],
      scope: { ...pick },
      allowance: null,
      ask: true,
    })
    setBusy(false)
    if (!result) return setError('Could not send. Try again.')
    setSent({ card: result, label, before })
    setText('')
  }
  async function change() {
    if (!card || busy) return
    setBusy(true)
    setError('')
    try {
      if (card.failedAt) await api.retryCard(canvasId, card.id)
      else await api.stopCard(canvasId, card.id)
    } catch {
      setError('Could not update request.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-2 rounded-card border border-line-soft bg-surface px-2 text-body shadow-sm max-lg:absolute max-lg:inset-x-2 max-lg:top-14">
        <strong className="max-w-[34%] truncate px-1" title={label}>
          {label}
        </strong>
        {card ? (
          <>
            <span className="min-w-0 flex-1 truncate">{card.status}</span>
            {!card.endedAt && (
              <Button disabled={busy || !connected} onClick={change}>
                {card.failedAt ? 'Retry' : 'Stop'}
              </Button>
            )}
            <Button
              variant="bare"
              aria-label="Close request"
              onClick={() => {
                setSent(undefined)
                setError('')
              }}
            >
              ×
            </Button>
          </>
        ) : (
          <>
            <Textarea
              variant="bare"
              rows={1}
              className="min-w-0 flex-1 resize-none border-l border-line-soft bg-transparent px-2"
              placeholder={connected ? 'Ask for a change' : 'Offline'}
              aria-label={`Request for ${label}`}
              value={text}
              disabled={busy}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void submit()
                }
              }}
            />
            <Button className="max-md:h-11" disabled={disabled} onClick={submit}>
              {busy ? 'Sending…' : 'Send'}
            </Button>
          </>
        )}
      </div>
      {(card || error) && (
        <section
          aria-live="polite"
          className="fixed right-4 bottom-16 max-h-[40vh] w-80 max-w-[92vw] overflow-auto rounded-panel border border-line-soft bg-surface p-3 text-body shadow-sm max-md:inset-x-0 max-md:bottom-0 max-md:w-full max-md:max-w-none"
        >
          <strong>Agents · {label}</strong>
          <p>
            {error ||
              (!connected
                ? 'Offline'
                : card?.failureReason || card?.reply || (card?.endedAt ? 'Finished' : 'Working…'))}
          </p>
          {card?.endedAt &&
            !card.failedAt &&
            (pair ? (
              <SavedAsk key={card.id} id={card.id} current={pair} />
            ) : (
              <p>{pair === null ? 'Preview unavailable' : 'Waiting for preview…'}</p>
            ))}
        </section>
      )}
    </>
  )
}
