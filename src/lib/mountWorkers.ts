/**
 * Mounted code could register a service worker before mounts were isolated (RC-549), and such a worker would
 * go on serving its pages without the sandbox. Only a page of Doop's own can remove it.
 */
export async function dropMountWorkers(): Promise<void> {
  const registrations = await navigator.serviceWorker?.getRegistrations()
  await Promise.all(
    (registrations ?? [])
      .filter((registration) => new URL(registration.scope).pathname.startsWith('/api/mounts/'))
      .map((registration) => registration.unregister()),
  )
}
