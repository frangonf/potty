// Bundle the existing offline React + Hono + SQLite review, plus editable
// modules for its optional Vite mode. No installer runs in either guest.
import { build } from 'esbuild'
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { writeNotes } from '../examples/branch/build.mjs'
import { packReview } from './review.mjs'

const root = 'examples/review-vite'
export async function writeVite(out) {
  await writeNotes(out)
  for (const name of ['app.json', 'server/main.jsx', 'server/Card.jsx'])
    copyFileSync(root + '/' + name, out + '/' + name)
  copyFileSync(out + '/dist/app.css', out + '/server/app.css')
  writeFileSync(
    out + '/server/index.html',
    readFileSync(out + '/dist/index.html', 'utf8').replace(
      '/app.js',
      '/main.jsx',
    ),
  )
  await build({
    stdin: {
      // Share the notebook with the compiled review. Leave its title in
      // the guest's editable Card.jsx module for hot replacement.
      contents: `
        export { default } from 'react'
        export { createRoot } from 'react-dom/client'
        export { Notebook } from './examples/branch/src/Notebook.tsx'
      `,
      resolveDir: process.cwd(),
    },
    outfile: out + '/server/react.js',
    bundle: true,
    minify: true,
    format: 'esm',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  return out
}
if (import.meta.main) {
  const out = 'dist/review-vite-app'
  rmSync(out, { force: true, recursive: true })
  const artifact = packReview(await writeVite(out))
  console.log(JSON.stringify({ directory: out, bytes: artifact.length }))
}
