import { DOOP_ATTR } from './doopAttrs.ts'
import type { Frame } from './types.ts'

const TABLE = new RegExp(`<script\\b[^>]*\\b${DOOP_ATTR.nav}\\b[^>]*>([\\s\\S]*?)</script>`, 'i')

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object'
const list = (value: unknown) => (Array.isArray(value) ? value.filter(isObject) : [])
const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)

const sections = new Set(['Start and rewards', 'Browse and create', 'Generating and My Space', 'Results and reports'])
// The original RC-597 tables group by journey section. These screen codes identify variants within them.
const screenByCode = new Map(
  [
    ['Home', 'W001 H01 G04b G05'],
    ['Video templates', 'H02'],
    ['My Space', 'M01 M02 done failed'],
    ['Text to Image', 'I01 I02'],
    ['Face swap', 'F01 F03 F-multi F01c G01'],
    ['Select face', 'F02 F04'],
    ['Generation', 'G02 G03 G04 G06'],
    ['Image result', 'R01 R03 R04'],
    ['Report', 'P02 P03 P04 P06'],
    ['Check-in', 'CI01 CI01b CI02 CI03'],
    ['Rewards', 'DR02'],
  ].flatMap(([name, codes]) => codes!.split(' ').map((code) => [code, name!] as const)),
)

function readTable(html: string) {
  try {
    const table: unknown = JSON.parse(TABLE.exec(html)?.[1] ?? 'null')
    if (!isObject(table)) return null
    const links = [...list(table.links), ...list(table.choices).flatMap((choice) => list(choice.options))]
    return { group: text(table.group), screen: text(table.screen), links }
  } catch {
    return null
  }
}

export function variantName({ name }: Pick<Frame, 'name'>): string {
  return name.includes(' · ') ? name.slice(name.indexOf(' · ') + 3) : name
}

type TapArea = readonly [left: number, top: number, right: number, bottom: number]

// RC-667 r7 control bounds on the approved 393 × 852 captures, keyed by screen and action.
const controls: Record<string, ReadonlyArray<readonly [RegExp, TapArea]>> = {
  H01: [
    [/template card/i, [224, 640, 365, 699]],
    [/centre \+/i, [157, 702, 221, 766]],
  ],
  F01: [
    [/upload your photo/i, [199, 98, 365, 315]],
    [/see all/i, [306, 330, 366, 356]],
  ],
  F02: [[/pick this face/i, [12, 742, 365, 808]]],
  F03: [[/^generate · enough/i, [12, 722, 365, 774]]],
  I02: [[/^tap generate/i, [12, 722, 365, 774]]],
  G04b: [[/view on the banner/i, [306, 645, 365, 682]]],
  G05: [[/^tap view$/i, [306, 645, 365, 692]]],
  G03: [[/view in my space/i, [12, 722, 365, 774]]],
  G04: [
    [/view in my space/i, [12, 722, 365, 774]],
    [/job keeps running/i, [337, 53, 366, 83]],
  ],
  done: [[/tap the item/i, [15, 153, 193, 390]]],
  failed: [[/^tap failed$/i, [15, 153, 193, 390]]],
  P02: [[/^choose other$/i, [12, 590, 365, 630]]],
}

export function screenBranches(frame: Frame, frames: readonly Frame[]) {
  const table = readTable(frame.html)
  if (!table) return []
  const code = frame.name.split(' · ')[0]!
  const legacy = !!table.group && sections.has(table.group)
  const seen = new Set<string>()
  return table.links.flatMap(({ to, label, enabled }) => {
    const target = frames.find((candidate) => candidate.id === to && candidate.id !== frame.id && !candidate.hidden)
    if (!target || enabled === false) return []
    const action = text(label) ?? variantName(target)
    if (table.links.some((link) => link.to === to && text(link.label)?.startsWith(`${action} · `))) return []
    if (
      legacy &&
      ((['F-multi', 'F01c'].includes(code) && /generate/i.test(action)) ||
        (/^my space, creatives$/i.test(variantName(frame)) && /tap the item|open the image/i.test(action)))
    )
      return []
    const name = legacy && code === 'F03' ? generateLabel(action) : action
    const key = `${target.id}:${name}`
    if (seen.has(key)) return []
    seen.add(key)
    const area = legacy ? controls[code]?.find(([pattern]) => pattern.test(name))?.[1] : undefined
    return [{ key, target, name, area }]
  })
}

function generateLabel(label: string) {
  return label
    .replace(/^Yes · Generating video$/, 'Generate · enough credits')
    .replace(/^No · Not enough credits$/, 'Generate · not enough credits')
}

type Variant = { frame: Frame; targets: string[] }
type ScreenStack = { name: string; variants: Variant[]; destinations: Set<string> }

export function screenStacks(frames: readonly Frame[]): ScreenStack[] {
  const stacks = new Map<string, ScreenStack>()
  const byFrame = new Map<string, string>()

  for (const frame of frames) {
    const table = !frame.hidden && readTable(frame.html)
    if (!table) continue
    const legacy = table.group && sections.has(table.group) ? screenByCode.get(frame.name.split(' · ')[0]!) : undefined
    const name = table.screen ?? legacy ?? variantName(frame)
    const stack = stacks.get(name) ?? { name, variants: [], destinations: new Set<string>() }
    stack.variants.push({ frame, targets: table.links.flatMap(({ to }) => text(to) ?? []) })
    stacks.set(name, stack)
    byFrame.set(frame.id, name)
  }

  for (const stack of stacks.values()) {
    for (const variant of stack.variants) {
      for (const id of variant.targets) {
        const target = byFrame.get(id)
        if (target && target !== stack.name) stack.destinations.add(target)
      }
    }
  }
  return [...stacks.values()]
}
