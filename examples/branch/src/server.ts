import { DatabaseSync } from 'node:sqlite'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'

const db = new DatabaseSync('seed.db')
const app = new Hono()
const list = () => ({
  notes: db.prepare('SELECT id, text FROM notes ORDER BY id').all(),
  server: `Node ${process.version} on ${process.platform} ${process.arch}`,
})

app.get('/api/notes', (c) => c.json(list()))
app.post('/api/notes', async (c) => {
  const { text } = await c.req.json<{ text?: unknown }>()
  if (typeof text !== 'string' || !text || text.length > 200)
    return c.text('Enter up to 200 characters', 400)
  db.prepare('INSERT INTO notes (text) VALUES (?)').run(text)
  console.log('Added a note')
  return c.json(list())
})
// Used by the browser test to check redirects, binary data and streaming.
app.get('/api/old', (c) => c.redirect('/api/notes'))
app.post('/api/echo', async (c) => c.body(await c.req.arrayBuffer()))
app.get('/api/ticks', () => {
  let timer: NodeJS.Timeout
  const stream = new ReadableStream({
    start(controller) {
      timer = setInterval(() => controller.enqueue('tick\n'), 100)
    },
    cancel() {
      clearInterval(timer)
      console.log('Ticks cancelled')
    },
  })
  return new Response(stream.pipeThrough(new TextEncoderStream()))
})

const port = Number(process.env.PORT)
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () =>
  console.log('Listening on ' + port),
)
