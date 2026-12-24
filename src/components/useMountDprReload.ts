import { useEffect, type RefObject } from 'react'
import { onDevicePixelRatioChange } from '../lib/devicePixelRatio'
import { resetMountForReload } from '../lib/neutralMountBridge'

/**
 * RC-449: the Compose runtime reads devicePixelRatio once, at boot, so a live page is booted again when it changes.
 * Its build revision does not move: its pictures cover it meanwhile, and its previewed edits are sent to the new page.
 */
export function useMountDprReload(
  frameId: string,
  url: string,
  enabled: boolean,
  iframeRef: RefObject<HTMLIFrameElement | null>,
): void {
  useEffect(() => {
    if (!enabled) return
    return onDevicePixelRatioChange(() => {
      const el = iframeRef.current
      if (!el) return
      resetMountForReload(frameId, {}, { keepEdits: true })
      el.setAttribute('src', el.getAttribute('src') ?? url)
    })
  }, [frameId, url, enabled, iframeRef])
}
