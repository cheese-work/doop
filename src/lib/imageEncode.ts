import { MAX_WEBP_SIDE } from '../../shared/exportScale'
/* a canvas asked for a type it cannot write answers PNG instead, so both checks look at what came back */
export function canEncodeWebp(): boolean {
  return document.createElement('canvas').toDataURL('image/webp')?.startsWith('data:image/webp') === true
}

export class WebpTooLargeError extends Error {}

/** A PNG drawn again by this browser's encoder, JPEG on white since it has no alpha. Throws rather than
 *  hand back another type than the one asked for. */
export async function reencodePng(png: Blob, type: 'image/jpeg' | 'image/webp', quality: number): Promise<Blob> {
  const bitmap = await createImageBitmap(png)
  if (type === 'image/webp' && Math.max(bitmap.width, bitmap.height) > MAX_WEBP_SIDE) {
    bitmap.close()
    throw new WebpTooLargeError()
  }
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no 2d canvas')
  if (type === 'image/jpeg') {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  ctx.drawImage(bitmap, 0, 0)
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b?.type === type ? resolve(b) : reject(new Error('encode failed'))), type, quality),
  )
}
