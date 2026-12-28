import { useEffect, useState } from 'react'

let configured: string | null | undefined
let request: Promise<string | null> | undefined

/** A hosted launch starts on the viewer and finishes on the server-configured mount origin. */
export function useMountOrigin(url: string): string | null | undefined {
  const [origin, setOrigin] = useState(configured)
  const hosted = typeof window !== 'undefined' && isHostedMount(url)
  useEffect(() => {
    if (!hosted) return
    request ??= fetch('/api/mount-origin', { signal: AbortSignal.timeout(5000) })
      .then(async (response) => {
        if (!response.ok) return null
        const data: { origin?: unknown } = await response.json()
        if (typeof data.origin !== 'string') return null
        const remote = new URL(data.origin)
        return (remote.protocol === 'https:' || remote.protocol === 'http:') &&
          remote.origin === data.origin &&
          remote.hostname !== window.location.hostname
          ? remote.origin
          : null
      })
      .catch(() => null)
    let live = true
    void request.then((value) => {
      configured = value
      if (live) setOrigin(value)
    })
    return () => {
      live = false
    }
  }, [hosted])
  return hosted ? origin : null
}

function isHostedMount(url: string): boolean {
  try {
    const target = new URL(url, window.location.origin)
    return target.origin === window.location.origin && target.pathname.startsWith('/api/mounts/')
  } catch {
    return false
  }
}

export function mountSandboxFlags(origin: string | null | undefined): string {
  // eslint-disable-next-line no-restricted-syntax -- The server grants this only for ticketed pages on a distinct site.
  return origin ? 'allow-scripts allow-forms allow-same-origin' : 'allow-scripts allow-forms'
}
