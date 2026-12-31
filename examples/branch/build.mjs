// Stands in for a CI job. Any tool can write this layout:
//   app.json  how to start the server and which paths it answers
//   dist/     compiled static files
//   server/   compiled server files and seed data
import { build } from 'esbuild'
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const root = 'examples/branch'
export async function buildNotes(backend) {
  if (!['node', 'fastapi'].includes(backend))
    throw Error('Unsupported Field notes backend.')
  const fastapi = backend === 'fastapi'
  const out = fastapi ? 'dist/branch-fastapi-app' : 'dist/branch-app'
  rmSync(out, { recursive: true, force: true })
  return writeNotes(out, fastapi)
}

// The comparison fixture supplies its own fresh temporary directory.
export async function writeNotes(out, fastapi = false) {
  mkdirSync(out + '/server', { recursive: true })
  cpSync(
    root + (fastapi ? '/app-fastapi.json' : '/app.json'),
    out + '/app.json',
  )
  cpSync(root + '/index.html', out + '/dist/index.html')
  await build({
    entryPoints: [root + '/src/app.tsx', root + '/src/app.css'],
    bundle: true,
    minify: true,
    format: 'esm',
    define: { 'process.env.NODE_ENV': '"production"' },
    outdir: out + '/dist',
  })
  if (fastapi) cpSync(root + '/src/notes.py', out + '/server/notes.py')
  else
    await build({
      entryPoints: [root + '/src/server.ts'],
      bundle: true,
      minify: true,
      platform: 'node',
      format: 'esm',
      outfile: out + '/server/server.mjs',
    })
  const db = new DatabaseSync(out + '/server/seed.db')
  db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)')
  const add = db.prepare('INSERT INTO notes (text) VALUES (?)')
  for (const text of ['Check the north fence', 'Refill the feeder', 'Call Ana'])
    add.run(text)
  db.close()
  return out
}

if (import.meta.main) await buildNotes('node')
