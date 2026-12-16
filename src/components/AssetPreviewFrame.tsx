import { useEffect, useState, type ComponentProps } from 'react'
import { hasAssetUrls, resolveAssetsToDataUrls } from '../lib/frameAssets'

/**
 * A display-only frame preview (`sandbox=""`: no scripts, and no cookies for
 * an access proxy to check). Shows `srcDoc` at once, then again with this
 * instance's assets inlined as `data:` URLs read through the page, so the
 * images in history, memory references, component sheets and moving drawings
 * load behind Cloudflare Access too (CHE-13222). The stored HTML is never
 * changed.
 */
export function AssetPreviewFrame({ srcDoc, ...rest }: Omit<ComponentProps<'iframe'>, 'sandbox'> & { srcDoc: string }) {
  const [resolved, setResolved] = useState<{ source: string; html: string } | null>(null)
  useEffect(() => {
    if (!hasAssetUrls(srcDoc)) return
    let live = true
    void resolveAssetsToDataUrls(srcDoc).then((html) => {
      if (live && html !== srcDoc) setResolved({ source: srcDoc, html })
    })
    return () => {
      live = false
    }
  }, [srcDoc])
  return <iframe {...rest} sandbox="" srcDoc={resolved?.source === srcDoc ? resolved.html : srcDoc} />
}
