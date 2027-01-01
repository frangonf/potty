import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { streamText, streamSSE } from 'hono/streaming'

const app = new Hono()
let release
let cancelled = 0
// One synthetic scanner. The second record requires a separate request
// from the client after receipt of the first, with a bounded lifetime.
function waitForClient(stream) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(false), 30000)
    function finish(ok) {
      if (release !== finish) return
      clearTimeout(timer)
      release = undefined
      resolve(ok)
    }
    release = finish
    stream.onAbort(() => {
      if (release === finish) cancelled++
      finish(false)
    })
  })
}
app.get('/events/status', (c) => c.json({ waiting: !!release, cancelled }))
app.post('/events/continue', (c) => {
  if (!release) return c.text('No scan', 409)
  release(true)
  return c.body(null, 204)
})
app.get('/events/sse', (c) => {
  if (release) return c.text('Busy', 409)
  return streamSSE(c, async (stream) => {
    const next = waitForClient(stream)
    await stream.writeSSE({ event: 'parcel', id: '1', data: 'Sorting' })
    if (await next)
      await stream.writeSSE({ event: 'parcel', id: '2', data: 'Delivered' })
  })
})
app.get('/events/chunks', (c) => {
  if (release) return c.text('Busy', 409)
  return streamText(c, async (stream) => {
    const next = waitForClient(stream)
    await stream.writeln('one')
    if (await next) await stream.writeln('two')
  })
})
serve({
  fetch: app.fetch,
  port: Number(process.env.PORT),
  hostname: '127.0.0.1',
})
