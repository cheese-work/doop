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
    return { group: text(table.group), screen: text(table.screen), targets: links.flatMap(({ to }) => text(to) ?? []) }
  } catch {
    return null
  }
}

export function variantName({ name }: Pick<Frame, 'name'>): string {
  return name.includes(' · ') ? name.slice(name.indexOf(' · ') + 3) : name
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
    stack.variants.push({ frame, targets: table.targets })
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
