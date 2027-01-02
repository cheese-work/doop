import { useEffect, type RefObject } from 'react'
import { onDevicePixelRatioChange } from '../lib/devicePixelRatio'
import { withBuildId } from '../lib/mountBuild'
import { resetMountForReload } from '../lib/neutralMountBridge'
import { useStore } from '../lib/store'
import { navigateMount } from '../lib/canvasPerformance'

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
      navigateMount(el, withBuildId(url, useStore.getState().mountFrames[frameId]?.buildId ?? null), frameId)
    })
  }, [frameId, url, enabled, iframeRef])
}
