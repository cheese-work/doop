import { useEffect, useState } from 'react'
import type { BuildInfo } from '../../shared/buildInfo'

let request: Promise<BuildInfo | null> | undefined

/** The immutable server stamp, asked once per page (again after a failed ask). */
export function loadBuildInfo(): Promise<BuildInfo | null> {
  request ??= fetch('/api/version')
    .then((res) => (res.ok ? res.json() : null))
    .then((value: BuildInfo | null) => (typeof value?.label === 'string' ? value : null))
    .catch(() => null)
    .then((value) => {
      if (!value) request = undefined
      return value
    })
  return request
}

/** Share the immutable server stamp across shell mounts. */
export function useBuildInfo(): BuildInfo | null {
  const [info, setInfo] = useState<BuildInfo | null>(null)
  useEffect(() => {
    let mounted = true
    void loadBuildInfo().then((value) => {
      if (mounted) setInfo(value)
    })
    return () => {
      mounted = false
    }
  }, [])
  return info
}
