import { useEffect, useState } from 'react'
import type { BuildInfo } from '../../shared/buildInfo'

let request: Promise<BuildInfo | null> | undefined

/** Share the immutable server stamp across shell mounts. */
export function useBuildInfo(): BuildInfo | null {
  const [info, setInfo] = useState<BuildInfo | null>(null)
  useEffect(() => {
    request ??= fetch('/api/version')
      .then((res) => (res.ok ? res.json() : null))
      .then((value: BuildInfo | null) => (typeof value?.label === 'string' ? value : null))
      .catch(() => null)
      .then((value) => {
        if (!value) request = undefined
        return value
      })
    let mounted = true
    void request.then((value) => {
      if (mounted) setInfo(value)
    })
    return () => {
      mounted = false
    }
  }, [])
  return info
}
