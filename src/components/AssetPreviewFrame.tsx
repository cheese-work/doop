import { forwardRef, useEffect, useState, type ComponentProps } from 'react'
import { hasAssetUrls, resolveAssetsToDataUrls } from '../lib/frameAssets'

/**
 * A display-only frame preview (`sandbox=""`: no scripts unless `scripts` is set, and no cookies for
 * an access proxy to check). Shows `srcDoc` at once, then again with this
 * instance's assets inlined as `data:` URLs read through the page, so the
 * images in history, memory references, component sheets and moving drawings
 * load behind Cloudflare Access too (CHE-13222). The stored HTML is never
 * changed.
 */
export const AssetPreviewFrame = forwardRef<
  HTMLIFrameElement,
  Omit<ComponentProps<'iframe'>, 'sandbox'> & {
    srcDoc: string
    /** let the document run its own scripts (still an opaque origin: no cookies, no parent access), for a
     *  sheet that reports the size it laid out at */
    scripts?: boolean
  }
>(function AssetPreviewFrame({ srcDoc, scripts = false, ...rest }, ref) {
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
  return (
    <iframe
      {...rest}
      ref={ref}
      sandbox={scripts ? 'allow-scripts' : ''}
      srcDoc={resolved?.source === srcDoc ? resolved.html : srcDoc}
    />
  )
})
