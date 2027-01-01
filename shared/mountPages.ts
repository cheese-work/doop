import { mountSlug } from './mountApps.ts'
import { mountRef } from './mountSwitch.ts'
import { ARCHIVE_PAGE_ID, canvasPages, pageFrames } from './pages.ts'
import type { CanvasPageInfo, ClientCanvas, PageMount } from './types.ts'

type Mount = Pick<PageMount, 'app' | 'branch'>
export function frameMountSource(
  frame: Pick<ClientCanvas['frames'][number], 'html' | 'mountSource'>,
): Mount | undefined {
  if (!frame.html) return frame.mountSource
  const ref = mountRef(frame.html)
  return ref ? { app: ref.app, branch: ref.branch } : undefined
}

type MountCanvas = Pick<ClientCanvas, 'id' | 'pages' | 'frames'>

export function parsePageMount(value: unknown): PageMount | undefined {
  if (typeof value !== 'object' || !value) return
  const { app, branch, kind } = value as Partial<PageMount>
  if (
    (kind === 'branch' || kind === 'flow') &&
    typeof app === 'string' &&
    app.trim() &&
    app.length <= 100 &&
    typeof branch === 'string' &&
    branch.trim() &&
    branch.length <= 250
  )
    return { kind, app: app.trim(), branch: branch.trim() }
}

export const pageMountLabel = ({ app, branch }: Mount) => `${app.toUpperCase()} / ${branch}`

export const samePageMount = (a: Mount, b: Mount) => a.app === b.app && mountSlug(a.branch) === mountSlug(b.branch)

export function pageMount(canvas: MountCanvas, page: CanvasPageInfo): PageMount | undefined {
  if (page.mount) return page.mount
  const refs = pageFrames(canvas, page.id).flatMap((frame) => frameMountSource(frame) ?? [])
  const [first] = refs
  if (first && refs.every((ref) => samePageMount(first, ref))) {
    return { kind: 'branch', app: first.app, branch: first.branch }
  }
}

export function findBranchPage(canvas: MountCanvas, mount: Mount): CanvasPageInfo | undefined {
  return canvasPages(canvas).find((page) => {
    if (page.ledger || page.finished || page.id === ARCHIVE_PAGE_ID) return false
    const source = pageMount(canvas, page)
    return source?.kind === 'branch' && samePageMount(source, mount)
  })
}
