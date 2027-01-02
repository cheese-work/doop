/**
 * Guide agent frame writes toward the mounted app's source. Existing HTML copies
 * retain the RC-639 warning on edit.
 */
import { frameSource } from './mountSource.ts'
import { screenBuildsOn } from './screenBuilds.ts'
import { store } from './store.ts'
import { detectMountUrl } from '../shared/mountApps.ts'
import { mountRef, screenKey } from '../shared/mountSwitch.ts'
import { framePageId } from '../shared/pages.ts'
import { WriteRefusedError } from './writeRefusal.ts'
import { captureFeature, type FeatureVia } from './featureEvents.ts'
import type { Frame } from '../shared/types.ts'

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * `Sa004Premium · new logo` holds the screen's whole name; `Premium · dark` leads with it, without the app's prefix.
 * The second is read only before the first `·`, so `Offer · Premium` stays unrelated.
 */
function isNamedAfter(name: string, screen: string, app: string): boolean {
  const whole = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(screen)}(?![\\p{L}\\p{N}])`, 'iu')
  return whole.test(name) || screenKey(name.split('·')[0]!.trim(), app) === screenKey(screen, app)
}

/** The mounted screen on the frame's page that its name copies; undefined for a mount or an unrelated frame. */
function copiedMount(frame: Frame) {
  const canvas = store.getCanvas(frame.canvasId)
  if (!canvas || detectMountUrl(frame.html)) return undefined
  const page = framePageId(canvas, frame)
  for (const mount of canvas.frames) {
    const ref = mountRef(mount.html)
    if (!ref?.screen || ref.missing || framePageId(canvas, mount) !== page) continue
    if (isNamedAfter(frame.name, ref.screen, ref.app)) return { mount, screen: ref.screen }
  }
  return undefined
}

/** How the pushed branch reaches the canvas on this server. */
const howItBuilds = (): string =>
  screenBuildsOn()
    ? 'Screen builds are on: a canvas follows the branch last picked for a build and builds its new commits by itself; ' +
      'for any other branch, ask a canvas member to pick the branch for a build in Doop.'
    : 'Doop does not build it automatically, and no MCP tool builds or publishes a mount: the canvas shows the old ' +
      'build until the branch is built and published to the mount host again, so ask whoever publishes this app to do that.'

/** What changes a mounted screen. */
async function mountNextStep(userId: string | undefined, mount: Frame, newScreen = false): Promise<string> {
  /* a source that cannot be read never turns a done write into an error */
  const source = await frameSource(userId, mount).catch(() => undefined)
  const known = (value: string | number | undefined) => (value === 'unknown' ? undefined : value)
  const file = known(source?.file)
  const where = file ? ` (${file}:${source!.line})` : ''
  const repository = known(source?.repository) ?? 'its source repository'
  const branch = known(source?.branch)
  const edit = newScreen ? 'write the new screen in Kotlin with a @Preview' : `change the Kotlin of that screen${where}`
  return (
    `Next step: ${edit} in ${repository}${branch ? ` on branch ${branch}` : ''}, ` +
    `commit and push the branch. ${howItBuilds()}`
  )
}

export async function mountCopyWarning(userId: string | undefined, frame: Frame): Promise<string | undefined> {
  const copied = copiedMount(frame)
  if (!copied) return undefined
  return (
    `NOT THE REAL SCREEN: “${frame.name}” is an HTML frame that copies the mounted screen ${copied.screen} ` +
    `(frame “${copied.mount.name}”, id ${copied.mount.id}). Your write was saved, but it changes nothing in the app. ` +
    (await mountNextStep(userId, copied.mount))
  )
}

export function isHostedScreen(frame: Frame): boolean {
  const ref = mountRef(frame.html)
  return !!ref && !ref.missing
}

export class MountHtmlRefusal extends WriteRefusedError {
  private readonly mount: Frame
  private readonly creating: boolean

  constructor(mount: Frame, creating: boolean) {
    super(
      creating
        ? 'No frame was saved. This canvas already has a mounted app screen. Use non_screen_reason only for a non-screen frame, such as a notes board or store artwork.'
        : 'No HTML was saved. This frame holds a mounted app screen. Add non-screen artwork in a separate frame using non_screen_reason.',
    )
    this.mount = mount
    this.creating = creating
  }

  async guidance(userId: string | undefined, via: FeatureVia, tool: string): Promise<string> {
    captureFeature(userId, 'mount_html_policy', via, { outcome: 'refused', tool })
    const nextStep = await mountNextStep(userId, this.mount, this.creating)
    const mountStep = this.creating ? ' When the build is published, add the preview with upsert_mount_frame.' : ''
    return `${this.message} ${nextStep}${mountStep}`
  }
}
