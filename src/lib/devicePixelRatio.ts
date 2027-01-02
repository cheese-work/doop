/** Call `onChange` whenever devicePixelRatio changes (a window moved to another monitor). Returns the unsubscribe. */
export function onDevicePixelRatioChange(onChange: () => void): () => void {
  let query: MediaQueryList
  const changed = () => {
    query.removeEventListener('change', changed)
    watch()
    onChange()
  }
  /* a query matches one ratio, so it is made again after each change */
  const watch = () => {
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    query.addEventListener('change', changed)
  }
  watch()
  return () => query.removeEventListener('change', changed)
}
