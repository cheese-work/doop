import { globSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const mountUi = /^src\/components\/(?:Neutral)?Mount[^/]*\.tsx$/
const branchFloatingUi =
  /MountMergeConfirm|alert-dialog|dropdown-menu|popover|@radix-ui\/react-dialog|showModal\s*\(|aria-modal|<dialog\b/i
const mountDialog = /\bfrom\s+['"][^'"]*\/Mount[^'"/]*(?:Dialog|Modal)['"]/i
const dialog =
  /\bfrom\s+['"][^'"]*(?:dialog|modal)['"]|<dialog\b|\bshowModal\s*\(|\baria-modal\s*=\s*\{?\s*['"]true['"]/i

function opensMountDialog(path: string, source: string) {
  // The existing Insert screen picker owns its dialog. Frame and branch controls stay on the canvas.
  if (path === 'src/components/MountedScreenPicker.tsx') {
    return branchFloatingUi.test(source) || (source.match(/<Modal\b/g)?.length ?? 0) !== 1
  }
  if (path === 'src/components/MountBranchControl.tsx' && (branchFloatingUi.test(source) || /ui\/modal/i.test(source)))
    return true
  return mountDialog.test(source) || (mountUi.test(path) && dialog.test(source))
}

describe('canvas mount UI stays inline', () => {
  it('has no mount dialog in the canvas controls', () => {
    const offenders = globSync('src/{components,pages}/**/*.tsx').filter((path) =>
      opensMountDialog(path, readFileSync(path, 'utf8')),
    )
    expect(offenders).toEqual([])
  })

  it('catches imported, native and ARIA dialogs while allowing an inline control', () => {
    const path = 'src/components/MountBranchControl.tsx'
    expect(opensMountDialog(path, "import { ConfirmDialog as Prompt } from './ui/alert-dialog'")).toBe(true)
    expect(opensMountDialog(path, '<dialog />')).toBe(true)
    expect(opensMountDialog(path, "import { Popover } from './ui/popover'")).toBe(true)
    expect(
      opensMountDialog(
        'src/components/FrameContextMenu.tsx',
        "import { MountCompareModal } from './MountCompareModal'",
      ),
    ).toBe(true)
    expect(opensMountDialog(path, '<div role="alertdialog" aria-modal="true" />')).toBe(true)
    expect(opensMountDialog(path, '<div role="alertdialog" />')).toBe(false)
    expect(opensMountDialog(path, '<div role="toolbar" />')).toBe(false)
  })
})

it('keeps canvas Find controls inline', () => {
  const find = readFileSync('src/components/FindBar.tsx', 'utf8')
  expect(find).not.toMatch(branchFloatingUi)
  expect(find).not.toMatch(/ui\/(modal|sheet)|<\w*(?:Modal|Dialog|Sheet)\b/)
})
