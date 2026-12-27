export interface ComposeCommand {
  previewId?: string
  replay?: boolean
  buildId?: string
  frameId: string
  url: string
  filePath?: string
  content?: string
  baseSha256?: string
}
