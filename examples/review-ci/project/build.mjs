import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { title, tasks } from '@workshop/catalog'

// Refuse to mix stale output or unrelated files into a review.
const out = 'review-output'
mkdirSync(out)
mkdirSync(out + '/dist')
mkdirSync(out + '/server')
copyFileSync('app.json', out + '/app.json')
const html = readFileSync('src/index.html', 'utf8')
writeFileSync(out + '/dist/index.html', html.replaceAll('__TITLE__', title))
for (const file of ['app.mjs', 'app.css'])
  copyFileSync('src/' + file, out + '/dist/' + file)
copyFileSync('src/server.mjs', out + '/server/server.mjs')

const db = new DatabaseSync(out + '/server/seed.db')
try {
  db.exec(
    'CREATE TABLE tasks (id INTEGER PRIMARY KEY, label TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0)',
  )
  const add = db.prepare('INSERT INTO tasks(label) VALUES (?)')
  for (const label of tasks) add.run(label)
} finally {
  db.close()
}
