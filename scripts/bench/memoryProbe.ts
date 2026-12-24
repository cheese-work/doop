/* Preloaded into the server the bench starts (NODE_OPTIONS --import, scripts/bench/server.ts), so
   the bench reads the server's own numbers without the server knowing, on BENCH_PROBE_PORT:
   `/cpu` the CPU time the process has used (user and system, every thread), `/memory` its heap used
   and RSS after a full garbage collection (--expose-gc). */
import { createServer } from 'node:http'
import { isMainThread } from 'node:worker_threads'

const port = Number(process.env.BENCH_PROBE_PORT)
/* NODE_OPTIONS reaches the server's workers and child processes too: workers skip it, and a child
   that finds the port taken stays quiet */
if (port && isMainThread) {
  createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/cpu') {
      const { user, system } = process.cpuUsage()
      res.end(JSON.stringify({ micros: user + system }))
      return
    }
    globalThis.gc?.()
    const { heapUsed, rss } = process.memoryUsage()
    res.end(JSON.stringify({ heapUsed, rss }))
  })
    .on('error', () => {})
    .listen(port, '127.0.0.1')
    .unref()
}
