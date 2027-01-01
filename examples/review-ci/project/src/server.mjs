import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync('seed.db')
const list = db.prepare('SELECT id, label, done FROM tasks ORDER BY id')
const toggle = db.prepare('UPDATE tasks SET done = 1 - done WHERE id = ?')
createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/api/health') return res.end('ready')
  const match = /^\/api\/tasks\/([1-9][0-9]{0,8})$/.exec(req.url)
  if (req.method === 'POST' && match) {
    if (!toggle.run(Number(match[1])).changes) return res.writeHead(404).end()
  } else if (req.method !== 'GET' || req.url !== '/api/tasks')
    return res.writeHead(404).end()
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(list.all()))
}).listen(Number(process.env.PORT), '127.0.0.1')
