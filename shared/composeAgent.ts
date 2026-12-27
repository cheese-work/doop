export interface ComposeCommand {
  replay?: boolean
  buildId?: string
  frameId: string
  url: string
  filePath?: string
  content?: string
  baseSha256?: string
}
