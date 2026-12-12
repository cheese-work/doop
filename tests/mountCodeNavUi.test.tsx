// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { MountSourceEditor } from '../src/components/MountInspector'
import { useMountDrafts } from '../src/lib/mountDrafts'
import {
  applyMountMessage,
  emptyMountState,
  goBackFromDefinition,
  goToDefinition,
  registerMountWindow,
  resetMountBridgeForTests,
  type MountComponent,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SCREEN = '@Composable\nfun Screen() {\n  Header("a")\n  Missing()\n}\n'
const COMPONENTS = '// ui\n\n@Composable\nfun Header(t: String) {\n  Text(t)\n}\n'
const header: MountComponent = {
  id: 'h',
  name: 'Header',
  sourceFile: 'src/Components.kt',
  line: 4,
  shared: true,
  instanceCount: 1,
  instanceNodeIds: [],
  internalNodeIds: [],
  editableProps: [],
}

const sourceMsg = (filePath: string, content: string, highlightLine: number | null = null) =>
  ({
    type: 'mount:source',
    filePath,
    language: 'kotlin',
    content,
    highlightLine,
    sha256: `sha-${filePath}`,
    readOnly: false,
  }) as const

describe('CHE-12504 Kotlin highlight + click-to-jump in the Code tab', () => {
  let root: Root
  let container: HTMLDivElement
  const post = vi.fn()

  beforeEach(() => {
    resetMountBridgeForTests()
    useMountDrafts.setState({ sources: {} })
    post.mockReset()
    registerMountWindow('f1', { postMessage: post } as unknown as Window)
    useStore.setState({
      mountFrames: { f1: { ...emptyMountState('https://x.test'), ready: true, components: [header] } },
    })
    applyMountMessage('f1', sourceMsg('src/Screen.kt', SCREEN, 3))
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = () =>
    act(async () =>
      root.render(
        <TooltipProvider>
          <MountSourceEditor frameId="f1" />
        </TooltipProvider>,
      ),
    )
  const state = () => useStore.getState().mountFrames.f1!
  const lastRequest = () => post.mock.calls.at(-1)![0] as { type: string; filePath?: string }

  it('renders highlighted tokens under the editable textarea without changing its text', async () => {
    await render()
    const layer = container.querySelector('[data-testid="mount-source-syntax"]')!
    expect(layer.textContent).toBe(SCREEN)
    expect(layer.querySelector('[data-token="annotation"]')?.textContent).toBe('@Composable')
    expect(layer.querySelector('[data-token="keyword"]')?.textContent).toBe('fun')
    expect(container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!.value).toBe(SCREEN)
  })

  it('underlines calls that resolve to a definition and leaves unknown ones alone', async () => {
    await render()
    const jumps = Array.from(container.querySelectorAll('[data-jump]')).map((el) => el.textContent)
    expect(jumps).toContain('Header')
    expect(jumps).not.toContain('Missing')
  })

  it('jumps to a component in another file, asks for it, lands on its line and shows the breadcrumb', async () => {
    await render()
    expect(goToDefinition('f1', 'Header', 3)).toBe(true)
    expect(lastRequest()).toMatchObject({ type: 'host:requestSource', filePath: 'src/Components.kt' })
    await act(async () => applyMountMessage('f1', sourceMsg('src/Components.kt', COMPONENTS, 1)))
    expect(state().source).toMatchObject({ filePath: 'src/Components.kt', highlightLine: 4 })
    await render()
    expect(container.querySelector('[data-testid="mount-source-breadcrumb"]')?.textContent).toContain(
      'Screen.kt:3 → Components.kt:4',
    )
    /* now both files are known: the parsed line wins over the component's reported line */
    expect(goToDefinition('f1', 'Screen', 5)).toBe(true)
  })

  it('goes back through the trail, and a second jump inside the loaded file needs no request', async () => {
    goToDefinition('f1', 'Header', 3)
    await act(async () => applyMountMessage('f1', sourceMsg('src/Components.kt', COMPONENTS, 1)))
    post.mockClear()
    expect(goToDefinition('f1', 'Header', 5)).toBe(true) /* same file: only the line moves */
    expect(post).not.toHaveBeenCalled()
    expect(state().source?.highlightLine).toBe(4)

    expect(goBackFromDefinition('f1')).toBe(true)
    expect(lastRequest()).toMatchObject({ type: 'host:requestSource', filePath: 'src/Screen.kt' })
    await act(async () => applyMountMessage('f1', sourceMsg('src/Screen.kt', SCREEN, 1)))
    expect(state().source).toMatchObject({ filePath: 'src/Screen.kt', highlightLine: 3 })
    expect(state().codeTrail).toEqual([{ filePath: 'src/Screen.kt', line: 3 }])
    expect(goBackFromDefinition('f1')).toBe(false)
  })

  it('refuses an unknown symbol and drops the trail when the selection opens another file', async () => {
    expect(goToDefinition('f1', 'Missing', 4)).toBe(false)
    goToDefinition('f1', 'Header', 3)
    await act(async () => applyMountMessage('f1', sourceMsg('src/Components.kt', COMPONENTS, 1)))
    expect(state().codeTrail).toHaveLength(2)
    await act(async () => applyMountMessage('f1', sourceMsg('src/Other.kt', 'fun Other() {}\n', 1)))
    expect(state().codeTrail).toEqual([])
  })

  it('Cmd/Ctrl+click on a symbol in the editor jumps; a plain click on editable code does not', async () => {
    await render()
    const editor = container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    const at = SCREEN.indexOf('Header') + 2
    editor.selectionStart = editor.selectionEnd = at
    act(() => {
      editor.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(post).not.toHaveBeenCalled()
    act(() => {
      editor.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))
    })
    expect(lastRequest()).toMatchObject({ type: 'host:requestSource', filePath: 'src/Components.kt' })
  })

  it('a plain click jumps when the file is read-only (browse mode); Back button returns', async () => {
    applyMountMessage('f1', { ...sourceMsg('src/Screen.kt', SCREEN, 3), readOnly: true })
    await render()
    const editor = container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    editor.selectionStart = editor.selectionEnd = SCREEN.indexOf('Header') + 1
    act(() => {
      editor.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(lastRequest().filePath).toBe('src/Components.kt')
    await act(async () => applyMountMessage('f1', { ...sourceMsg('src/Components.kt', COMPONENTS, 1), readOnly: true }))
    await render()
    post.mockClear()
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="mount-source-back"]')!.click()
    })
    expect(lastRequest().filePath).toBe('src/Screen.kt')
  })
})
