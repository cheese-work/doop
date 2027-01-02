import { it, expect } from 'vitest'
import { Client, startServer } from './harness'
import sharp from 'sharp'
it('keeps B1/B2 through B3, checks ownership and size, and never publishes a URL', async () => {
  const server = await startServer({ RESIDENT_TASK_LIMIT: '5' })
  try {
    const owner = await new Client(server).signUp('alice@test.dev', 'Alice')
    const stranger = await new Client(server).signUp('bob@test.dev', 'Bob')
    const canvas = await (await owner.post('/api/canvases', { name: 'Checkout' })).json()
    const base = '/api/canvases/' + canvas.id
    const frame = await (await owner.post(base + '/frames', { name: 'Pay', width: 200, height: 200 })).json()
    const task = await (
      await owner.post(base + '/cards', { title: 'Pay', scope: { frameId: frame.id, selector: '#pay' } })
    ).json()
    expect(task, JSON.stringify(task)).toHaveProperty('id')
    const path = base + '/cards/' + task.id
    await owner.post(path + '/done', {})
    const url = path + '/pictures'
    const side = async (background: string) => ({
      bounds: { x: 2, y: 4, width: 20, height: 20 },
      png: (
        await sharp({ create: { width: 20, height: 20, channels: 3, background } })
          .png()
          .toBuffer()
      ).toString('base64'),
    })
    const pair = { before: await side('blue'), after: await side('green') }
    expect((await stranger.get(url)).status).toBe(403)
    expect((await stranger.post(url, pair)).status).toBe(403)
    expect((await owner.get(url)).status).toBe(404)
    expect((await owner.post(url, { ...pair, after: { ...pair.after, png: 'a'.repeat(690000) } })).status).toBe(400)
    expect((await owner.post(url, pair)).status).toBe(200)
    await owner.post(url, { ...pair, after: await side('red') })
    expect(await (await owner.get(url)).json()).toEqual(pair)
  } finally {
    await server.stop()
  }
}, 60000)
