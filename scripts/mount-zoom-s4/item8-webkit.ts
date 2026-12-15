/* S4 item 8 (CHE-13190): the constrained-WebKit override still shows static tiles above the tile threshold.
 *
 *   npx tsx scripts/mount-zoom-s4/item8-webkit.ts
 *
 * Chrome is given an iPhone Safari user agent and touch points before the page loads, so doop's own
 * isConstrainedWebKit() is true (no test hook). At 150%, 334% and 1600% (all above the 80% tile threshold)
 * it prints `/tile?` requests since the zoom, the tile layer elements in the DOM, and `data-mount-crop`.
 * Pass: at least one `/tile?` request per zoom, a tile element in the DOM, and no live crop. */
import { runItem, sleep } from './rig.ts'

const ZOOMS = [1.5, 3.34, 16]

void runItem({
  item: 8,
  title: 'constrained-WebKit override: static tiles above the tile threshold, no live crop',
  rig: { constrainedWebKit: true },
  async measure(app) {
    const failures: string[] = []
    const values: Record<string, unknown> = {}
    const constrained = await app.page.evaluate(() => navigator.userAgent)
    values.userAgent = constrained
    await app.focusFrame()
    for (const zoom of ZOOMS) {
      const key = `${Math.round(zoom * 100)}%`
      /* the frame is fitted on focus, which may already have loaded this zoom's tile: start each zoom from 100% */
      await app.zoomTo(1)
      await sleep(1500)
      app.clearTiles()
      await app.zoomTo(zoom)
      await sleep(4000)
      const dom = await app.page.evaluate(() => ({
        cropTileImages: document.querySelectorAll('[data-testid="mount-crop-tile"]').length,
        tileLayers: document.querySelectorAll('[data-testid="mount-crop-tile-layer"]').length,
        screenTileHost: document.querySelectorAll('[data-testid="screen-tile-host"] *').length,
        backdrop: document.querySelectorAll('[data-testid="mount-backdrop"]').length,
      }))
      const crop = await app.crop()
      values[key] = { tileRequests: app.tiles.length, firstTile: app.tiles[0] ?? null, dom, crop }
      if (app.tiles.length === 0) failures.push(`${key}: no /tile? request`)
      if (dom.cropTileImages + dom.tileLayers + dom.screenTileHost === 0)
        failures.push(`${key}: no tile element in the DOM`)
      if (crop) failures.push(`${key}: a live crop ${JSON.stringify(crop)} on constrained WebKit`)
    }
    return { values, failures }
  },
})
