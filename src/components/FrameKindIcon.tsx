import { useStore } from '../lib/store'

export type FrameKind = 'compose' | 'html'

/** Compose cube palette: green #3DDC84, blue #4285F4, dark navy #073042, white. */
const COMPOSE = { green: '#3DDC84', blue: '#4285F4', navy: '#073042', white: '#FFFFFF' } as const
/** HTML5 orange and CSS3 blue. */
const HTML = '#E34F26'
const CSS = '#1572B6'

const LABELS: Record<FrameKind, string> = { compose: 'Jetpack Compose', html: 'HTML and CSS' }

/** Canonical Jetpack Compose cube. */
function ComposeCube({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 1.5L21 6.75V17.25L12 22.5L3 17.25V6.75L12 1.5Z" fill={COMPOSE.navy} />
      <path d="M12 1.5L21 6.75L12 12L3 6.75L12 1.5Z" fill={COMPOSE.green} />
      <path d="M12 12L21 6.75V17.25L12 22.5V12Z" fill={COMPOSE.blue} />
      <circle cx="12" cy="12" r="2.4" fill={COMPOSE.white} />
    </svg>
  )
}

/** Paired HTML and CSS badges. */
function HtmlCssBadge({ size }: { size: number }) {
  const w = Math.round(size * 1.7)
  return (
    <svg width={w} height={size} viewBox="0 0 34 20" fill="none" aria-hidden="true">
      <path d="M1 1H16L15 19H2Z" fill={HTML} />
      <path d="M18 1H33L32 19H19Z" fill={CSS} />
      <path d="M5 6H12M5 10H11M6 14H11" stroke={COMPOSE.white} strokeWidth="1.6" strokeLinecap="round" />
      <path d="M22 6H29M22 10H28M23 14H28" stroke={COMPOSE.white} strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

/**
 * The frame-kind icon shown before a frame's name, on the canvas header and in
 * the Layers panel: the Compose cube for a mounted or externally rendered
 * Compose frame, the paired HTML and CSS badge for any other frame.
 */
export function FrameKindIcon({
  kind,
  size = 12,
  testId = 'frame-kind-icon',
}: {
  kind: FrameKind
  size?: number
  testId?: string
}) {
  return (
    <span
      data-testid={testId}
      data-kind={kind}
      title={LABELS[kind]}
      aria-label={LABELS[kind]}
      role="img"
      className="inline-flex shrink-0 items-center"
    >
      {kind === 'compose' ? <ComposeCube size={size} /> : <HtmlCssBadge size={size} />}
    </span>
  )
}

/** Whether the frame renders through a Compose runtime (mounted or external renderer). */
export function useFrameKind(frameId: string, mounted: boolean): FrameKind {
  const external = useStore((s) => !!s.externalRendererFramesById[frameId])
  return mounted || external ? 'compose' : 'html'
}
