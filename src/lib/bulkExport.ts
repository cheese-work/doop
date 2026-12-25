import type { Frame } from '../../shared/types'
import { renderFrameExport } from './frameExport'

export interface FrameNote {
  name: string
  message: string
}

export interface BulkExport {
  /** null when no frame rendered, or the person gave up */
  zip: Blob | null
  failed: FrameNote[]
  /** frames that are in the ZIP but not quite as asked (scale, picture at rest) */
  notes: FrameNote[]
}

/** "Home@2x.png", then "Home@2x (2).png": case-insensitive, since the file systems people unzip onto are. */
function unused(fileName: string, taken: Set<string>): string {
  const dot = fileName.lastIndexOf('.')
  let candidate = fileName
  for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) {
    candidate = `${fileName.slice(0, dot)} (${n})${fileName.slice(dot)}`
  }
  taken.add(candidate.toLowerCase())
  return candidate
}

/** Images of many frames in one ZIP. One at a time: a mount needs one of the few live slots. */
export async function zipFrameImages(
  frames: readonly Frame[],
  format: 'png' | 'webp',
  scale: number,
  { onProgress, signal }: { onProgress?: (done: number) => void; signal?: AbortSignal } = {},
): Promise<BulkExport> {
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  const taken = new Set<string>()
  const failed: FrameNote[] = []
  const notes: FrameNote[] = []
  for (const [index, frame] of frames.entries()) {
    if (signal?.aborted) break
    onProgress?.(index)
    try {
      const result = await renderFrameExport(frame, format, scale)
      if (!result.ok) failed.push({ name: frame.name, message: result.message })
      else {
        zip.file(unused(result.fileName, taken), await result.blob.arrayBuffer())
        if (result.note) notes.push({ name: frame.name, message: result.note })
      }
    } catch (err) {
      failed.push({ name: frame.name, message: err instanceof Error ? err.message : String(err) })
    }
  }
  const empty = signal?.aborted || !taken.size
  return { zip: empty ? null : await zip.generateAsync({ type: 'blob' }), failed, notes }
}
