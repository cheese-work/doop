export interface ComposeCommand {
  /** Known build-source origin for replay after server history eviction; never used for live editor writes. */
  replayBaseSha256?: string
  previewId?: string
  replay?: boolean
  buildId?: string
  frameId: string
  url: string
  filePath?: string
  includeNodes?: boolean
  content?: string
  baseSha256?: string
}
