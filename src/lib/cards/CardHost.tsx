import { useEffect, useMemo, type ReactNode } from 'react'
import { validateCard, type CardNode, type Rejection, type ValidateOptions } from './validate'

export interface CardHostProps {
  /** Untrusted payload: object or JSON text. */
  payload: unknown
  options?: ValidateOptions
  /** Receives a URI that already passed the validator. */
  onAction?: (uri: string) => void
  onReject?: (rejection: Rejection) => void
}

function renderNode(node: CardNode, key: number, onAction?: (uri: string) => void): ReactNode {
  const kids = node.children.map((c, i) => renderNode(c, i, onAction))
  switch (node.type) {
    case 'Column':
      return (
        <div key={key} data-card="Column" className="flex flex-col gap-2">
          {kids}
        </div>
      )
    case 'Row':
      return (
        <div key={key} data-card="Row" className="flex flex-row gap-2">
          {kids}
        </div>
      )
    case 'Text':
      return (
        <p key={key} data-card="Text">
          {node.props.text}
        </p>
      )
    case 'PromoBanner': {
      const { title, body, ctaLabel, actionUri } = node.props
      return (
        <section key={key} data-card="PromoBanner" className="flex flex-col gap-1 rounded-md border p-3">
          <h3 className="font-semibold">{title}</h3>
          {body ? <p>{body}</p> : null}
          {ctaLabel && actionUri ? (
            <a
              href={actionUri}
              rel="noopener noreferrer"
              onClick={(e) => {
                if (!onAction) return
                e.preventDefault()
                onAction(actionUri)
              }}
            >
              {ctaLabel}
            </a>
          ) : null}
        </section>
      )
    }
    default:
      // unreachable after validation; defence in depth: render nothing
      return null
  }
}

/** Fail-closed: a payload that does not validate renders nothing and is reported via onReject. */
export function CardHost({ payload, options, onAction, onReject }: CardHostProps) {
  const hosts = options?.allowedActionHosts
  const result = useMemo(() => validateCard(payload, { allowedActionHosts: hosts }), [payload, hosts])
  useEffect(() => {
    if (!result.ok) onReject?.(result)
  }, [result, onReject])
  return result.ok ? <>{renderNode(result.card.root, 0, onAction)}</> : null
}
