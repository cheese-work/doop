import { createPortal } from 'react-dom'
import { Textarea } from './ui/textarea'
import { captureAsk, followAsk, type AskSource, type AskPair } from '../lib/askCrops'
import { useState } from 'react'
import { backFromAsk, picturesPath, SavedAsk } from './SavedAsk'
import { api, req } from '../lib/api'
import { useStore } from '../lib/store'
import { findMountNode, parseMountNodeId } from '../lib/neutralMountBridge'
import { buildLayerTree, findLayer, layerName } from '../lib/layers'
import { sendPrompt } from './PromptBar'
import { Button } from './ui/button'
import type { AgentTask } from '../../shared/types'

export function AskBar({
  canvasId,
  hidden,
  slot,
  rowRef,
  showReply,
}: {
  canvasId: string
  hidden: boolean
  slot: HTMLDivElement | 'mobile' | null
  rowRef?: (node: HTMLElement | null) => void
  showReply: () => void
}) {
  const pick = useStore((s) => (s.selectedElements.length <= 1 && s.selectedIds.length <= 1 ? s.selectedElement : null))
  const frame = useStore((s) => s.canvas?.frames.find((f) => f.id === pick?.frameId))
  const nodes = useStore((s) => pick && s.mountFrames[pick.frameId]?.nodes)
  const connected = useStore((s) => s.connected)
  const [sent, setSent] = useState<{
    card: AgentTask
    label: string
    before: boolean
    pair?: AskPair | null
    saveFailed?: boolean
  }>()
  const live = useStore((s) => sent && s.tasks.find((t) => t.id === sent.card.id))
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const card = live ?? sent?.card
  const pair = !sent?.before || !card?.askRender ? null : sent.pair
  function follow(card: AgentTask, before?: AskSource) {
    if (!before) return
    followAsk(canvasId, card, before, (pair) => {
      if (pair)
        void req(picturesPath(canvasId, card.id), { method: 'POST', body: JSON.stringify(pair) }).catch(() => {
          setSent((current) => (current?.card.id === card.id ? { ...current, saveFailed: true } : current))
        })
      setSent((current) => (current?.card.id === card.id ? { ...current, pair } : current))
    })
  }
  const comparing = useStore((s) => s.askCompare)
  if (comparing)
    return (
      <Button
        ref={rowRef}
        className={rowRef ? 'absolute left-3 top-full mt-2' : 'max-md:absolute max-md:left-3 max-md:top-27 max-md:h-11'}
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
    showReply()
    if (!result) return setError('Could not send. Try again.')
    setSent({ card: result, label, before: !!before })
    follow(result, before)
    setText('')
  }
  async function change() {
    if (!card || busy) return
    setBusy(true)
    setError('')
    try {
      if (card.failedAt) {
        await api.retryCard(canvasId, card.id)
      } else await api.stopCard(canvasId, card.id)
    } catch {
      setError('Could not update request.')
    } finally {
      setBusy(false)
    }
  }
  const waiting = card?.askRender && sent?.before && pair === undefined
  const reply = (card?.endedAt || card?.failedAt || error) && (
    <section
      aria-live="polite"
      className={
        slot === 'mobile'
          ? 'fixed inset-x-3 bottom-24 max-h-[32vh] overflow-auto rounded-panel bg-surface p-3 text-body shadow-ring'
          : 'border-b border-line-soft p-3 text-body'
      }
    >
      <strong>Agents · {label}</strong>
      <p>
        {error ||
          (!connected ? 'Offline' : card?.failureReason || card?.reply || (card?.endedAt ? 'Finished' : 'Working…'))}
      </p>
      {sent?.saveFailed && <p>Pictures could not be saved.</p>}
      {card?.endedAt &&
        !card.failedAt &&
        (pair ? (
          <SavedAsk key={card.id} id={card.id} current={pair} />
        ) : (
          <p>{pair === null ? 'Preview unavailable' : 'Waiting for preview…'}</p>
        ))}
    </section>
  )
  return (
    <>
      <div
        data-ask-row
        ref={rowRef}
        className={`flex min-w-0 flex-1 items-center gap-2 rounded-card border border-line-soft bg-surface px-2 text-body shadow-sm ${rowRef ? 'absolute inset-x-3 top-full mt-2 mx-auto max-w-2xl' : 'max-md:absolute max-md:inset-x-3 max-md:top-27'}`}
      >
        <strong className="max-w-[34%] truncate px-1" title={label}>
          {label}
        </strong>
        {card ? (
          <>
            <span className="min-w-0 flex-1 truncate">
              {card.failedAt ? 'Failed' : card.endedAt ? (waiting ? 'Waiting for preview…' : 'Finished') : 'Working…'}
            </span>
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
      {slot === 'mobile' ? reply : slot && createPortal(reply, slot)}
    </>
  )
}
