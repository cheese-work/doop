import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useStore } from '../lib/store'
import { currentPageCanvas } from '../lib/pages'
import { framesToMount } from '../lib/frameCulling'

const sameSet = (a: ReadonlySet<string> | null, b: ReadonlySet<string>) =>
  a !== null && a.size === b.size && [...a].every((id) => b.has(id))

const SETTLE_MOUNT_MS = 650
const FLY_SETTLE_MS = 1200
const DRIP_PER_FRAME = 1
const DEFER_FRAME_THRESHOLD = 8

/** Ids of the frames that go without an iframe (see frameCulling). Recomputed on a
 *  camera move, a frame change or a selection change, without touching DOM layout
 *  during camera ticks. Selected/new frames mount immediately; background frames
 *  entering view during active pan/zoom/flyTo wait until camera motion settles and
 *  drip in incrementally so multi-iframe boots never stall interaction FPS. */
export function useCulledFrames(stage: RefObject<HTMLElement | null>): ReadonlySet<string> | null {
  const [culled, setCulled] = useState<ReadonlySet<string> | null>(null)
  const sizeRef = useRef({ width: 0, height: 0 })

  useLayoutEffect(() => {
    const el = stage.current
    if (!el) return
    const measure = () => {
      sizeRef.current = { width: el.clientWidth, height: el.clientHeight }
    }
    measure()

    let settleTimer = 0
    let dripRaf = 0
    let pendingFit = false
    let flyingUntil = 0
    const cancelPending = () => {
      if (settleTimer) {
        window.clearTimeout(settleTimer)
        settleTimer = 0
      }
      if (dripRaf) {
        window.cancelAnimationFrame(dripRaf)
        dripRaf = 0
      }
    }

    function computeTarget(): { allIds: string[]; want: Set<string> } | null {
      const s = useStore.getState()
      const frames = currentPageCanvas()?.frames
      const size = sizeRef.current
      if (!frames || size.width <= 0 || size.height <= 0) return null
      const want = framesToMount(frames, s.viewport, size, new Set(s.selectedIds))
      return { allIds: frames.map((f) => f.id), want }
    }

    function applyImmediate() {
      cancelPending()
      const target = computeTarget()
      if (!target) return
      const far = new Set(target.allIds.filter((id) => !target.want.has(id)))
      setCulled((prev) => (sameSet(prev, far) ? prev : far))
    }

    function dripToTarget() {
      dripRaf = 0
      const waitFly = flyingUntil - performance.now()
      if (waitFly > 0) {
        scheduleSettledMount(waitFly)
        return
      }
      const target = computeTarget()
      if (!target) return
      let needMore = false
      setCulled((prev) => {
        if (!prev) return new Set(target.allIds.filter((id) => !target.want.has(id)))
        const next = new Set(prev)
        let changed = false
        for (const id of target.allIds) {
          if (!target.want.has(id) && !next.has(id)) {
            next.add(id)
            changed = true
          }
        }
        let mountedNow = 0
        for (const id of target.want) {
          if (next.has(id)) {
            if (mountedNow < DRIP_PER_FRAME) {
              next.delete(id)
              mountedNow++
              changed = true
            } else {
              needMore = true
            }
          }
        }
        return changed ? next : prev
      })
      if (needMore) dripRaf = window.requestAnimationFrame(dripToTarget)
    }

    function scheduleSettledMount(delay = SETTLE_MOUNT_MS) {
      cancelPending()
      const wait = Math.max(delay, flyingUntil - performance.now())
      settleTimer = window.setTimeout(() => {
        settleTimer = 0
        dripToTarget()
      }, wait)
    }

    applyImmediate()

    const ro = new ResizeObserver(() => {
      measure()
      if (!pendingFit) applyImmediate()
    })
    ro.observe(el)

    /* the store also churns on cursors and presence: only these fields matter */
    const unsub = useStore.subscribe((s, prev) => {
      if (s.canvas?.id !== prev.canvas?.id || s.activePageId !== prev.activePageId) {
        cancelPending()
        pendingFit = true
        const frames = currentPageCanvas()?.frames
        if (frames) setCulled(new Set(frames.map((f) => f.id)))
        return
      }
      if (s.canvas !== prev.canvas) {
        if (pendingFit) {
          const frames = currentPageCanvas()?.frames
          if (frames) setCulled(new Set(frames.map((f) => f.id)))
          return
        }
        applyImmediate()
        return
      }
      if (s.viewport !== prev.viewport && pendingFit) {
        pendingFit = false
        applyImmediate()
        return
      }
      if (s.flyTo !== prev.flyTo && s.flyTo) {
        flyingUntil = performance.now() + FLY_SETTLE_MS
        scheduleSettledMount(FLY_SETTLE_MS)
      }
      if (s.selectedIds !== prev.selectedIds && s.selectedIds.length > 0) {
        const ids = s.selectedIds
        const flyBefore = prev.flyTo
        queueMicrotask(() => {
          const cur = useStore.getState()
          /* if a flyTo flight was kicked off in the same action (e.g. stepFrame N),
             wait for the camera to land instead of booting an iframe mid-flight */
          if (cur.flyTo !== flyBefore) return
          setCulled((prevCulled) => {
            if (!prevCulled) return prevCulled
            let next: Set<string> | null = null
            for (const id of ids) {
              if (prevCulled.has(id)) {
                next ??= new Set(prevCulled)
                next.delete(id)
              }
            }
            return next ?? prevCulled
          })
        })
      }
      if (s.viewport !== prev.viewport) {
        const frameCount = currentPageCanvas()?.frames.length ?? 0
        if (frameCount <= DEFER_FRAME_THRESHOLD && performance.now() >= flyingUntil) applyImmediate()
        else scheduleSettledMount()
      } else if (s.selectedIds !== prev.selectedIds) {
        scheduleSettledMount()
      }
    })
    return () => {
      cancelPending()
      ro.disconnect()
      unsub()
    }
  }, [stage])
  return culled
}
