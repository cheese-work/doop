import compression from 'compression'
import express, { Router } from 'express'
import { basename, join } from 'node:path'
import { constants } from 'node:zlib'

// Vite's emitted content hash changes when the bundle contents change.
const fingerprintedBundle = /-[a-z0-9_-]{8}\.(?:js|css)$/i

export function clientAssets(dist: string) {
  return Router().use(
    compression({
      brotli: { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } },
      filter: (req, res) => res.statusCode === 200 && compression.filter(req, res),
    }),
    express.static(join(dist, 'assets'), {
      setHeaders(res, file) {
        // Conditional responses must also vary by the requested representation.
        res.appendHeader('Vary', 'Accept-Encoding')
        if (fingerprintedBundle.test(basename(file))) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        }
      },
    }),
  )
}
