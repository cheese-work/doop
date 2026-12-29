import { useEffect, useState } from 'react'

const lookups = new Map<string, Promise<string | null>>()

/** Hosted launches begin at Doop and redirect to the assigned build host. */
function lookup(path: string): Promise<string | null> {
  const current = lookups.get(path)
  if (current) return current
  const query = new URLSearchParams({ path })
  const pending = fetch('/api/mount-origin?' + query, { signal: AbortSignal.timeout(5000) })
    .then(async (response) => {
      if (!response.ok) throw new Error('mount origin unavailable')
      const { origin }: { origin?: unknown } = await response.json()
      if (origin === null || origin === undefined) return null
      if (typeof origin !== 'string') throw new Error('bad mount origin')
      const remote = new URL(origin)
      if (
        !/^https?:$/.test(remote.protocol) ||
        remote.origin !== origin ||
        remote.hostname === window.location.hostname
      )
        throw new Error('bad mount origin')
      return origin
    })
    .catch((error: unknown) => {
      lookups.delete(path)
      throw error
    })
  lookups.set(path, pending)
  return pending
}

export function useMountOrigin(url: string): string | null | undefined {
  const target = typeof window === 'undefined' ? null : URL.parse(url, window.location.origin)
  const local = target !== null && target.origin === window.location.origin
  const path = local && target.pathname.startsWith('/api/mounts/') ? target.pathname : null
  const [resolved, setResolved] = useState<{ path: string; origin: string | null }>()
  useEffect(() => {
    if (!path) return
    let active = true
    let retry: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      void lookup(path).then(
        (origin) => {
          if (active) setResolved({ path, origin })
        },
        () => {
          if (active) retry = setTimeout(load, 1000)
        },
      )
    }
    load()
    return () => {
      active = false
      clearTimeout(retry)
    }
  }, [path])
  if (path) return resolved?.path === path ? resolved.origin : undefined
  return target && /^https?:$/.test(target.protocol) && !local ? target.origin : null
}

export function isExternalMountUrl(url: string, origin: string | null | undefined): boolean {
  return !!origin && URL.parse(url, window.location.href)?.origin === origin
}

export function mountSandboxFlags(origin: string | null | undefined): string {
  // eslint-disable-next-line no-restricted-syntax -- Only an origin distinct from Doop may retain its identity.
  return origin ? 'allow-scripts allow-forms allow-same-origin' : 'allow-scripts allow-forms'
}
