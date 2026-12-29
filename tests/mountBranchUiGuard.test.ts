import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const floating =
  /MountMergeConfirm|alert-dialog|dropdown-menu|popover|@radix-ui\/react-dialog|showModal\s*\(|aria-modal|<dialog\b/

it('keeps branch choices and switch confirmation inline on the canvas and in the existing picker', () => {
  const read = (name: string) => readFileSync(`src/components/${name}.tsx`, 'utf8')
  const control = read('MountBranchControl')
  const picker = read('MountedScreenPicker')
  expect(control).not.toMatch(floating)
  expect(control).not.toMatch(/ui\/modal/)
  expect(picker).not.toMatch(floating)
  // The Insert Mounted Screen picker already has its own dialog.
  expect(picker.match(/<Modal\b/g)).toHaveLength(1)
})

it('keeps canvas Find controls inline', () => {
  const find = readFileSync('src/components/FindBar.tsx', 'utf8')
  expect(find).not.toMatch(floating)
  expect(find).not.toMatch(/ui\/(modal|sheet)|<\w*(?:Modal|Dialog|Sheet)\b/)
})
