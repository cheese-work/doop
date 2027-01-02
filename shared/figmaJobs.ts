export type FigmaFrameResult = {
  figmaId: string
  name: string
  state: 'imported' | 'existing' | 'failed'
  frameId?: string
  error?: string
  fallbacks?: string[]
}

export type FigmaJobResult = {
  id: string
  state: 'queued' | 'running' | 'waiting' | 'paused' | 'done'
  total: number | null
  frames: FigmaFrameResult[]
  retryAt: number | null
  error: string | null
  recovery: 'reconnect' | 'access_denied' | null
}
