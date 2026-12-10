/** Layout containers take Spacing and container Alignment; leaf composables do not. */
const LAYOUT_CONTAINERS = new Set([
  'Column',
  'Row',
  'Box',
  'LazyColumn',
  'LazyRow',
  'FlowRow',
  'FlowColumn',
  'Surface',
  'Card',
])

export function isLayoutContainerComposable(composable: string): boolean {
  const simple = composable.trim().split('.').pop() ?? ''
  return LAYOUT_CONTAINERS.has(simple)
}
