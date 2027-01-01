import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { writeNotes } from '../examples/branch/build.mjs'
import { writeVite } from './review-vite.mjs'
import { packReview } from './review.mjs'
import { buildReviewLayer } from './review-layer.mjs'
import { publishReview } from '../services/reviews/store.ts'

// The synthetic candidate has exactly one different input. Keep it editable
// so a reviewer can test a fix with a terminal, a patch and a service restart.
export async function demoReviews(
  target,
  {
    vite = false,
    fastapi = false,
    services = false,
    django = false,
    next = false,
    layers = false,
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'potty-review-example-'))
  try {
    const expiresAt = Date.now() + 6 * 86400000
    function add(path, pr, repository = 'examples/field-notes') {
      const bytes = packReview(path)
      const { id, metadata } = publishReview(target, bytes, {
        repository,
        pr,
        sha: hash('sha256', bytes).slice(0, 40),
        visibility: 'public',
        expiresAt,
      })
      const layer = layers && buildReviewLayer(id, metadata, bytes)
      if (layer)
        writeFileSync(join(target, id + '.layers'), layer, { flag: 'wx' })
      return id
    }
    const node = join(root, 'node')
    if (vite) await writeVite(node)
    else await writeNotes(node)
    const source = readFileSync('examples/branch/src/server.ts', 'utf8').split(
      'text.length > 200',
    )
    if (source.length !== 2) throw Error('Expected one note length check')
    await build({
      stdin: {
        contents:
          "import { limit } from './limit.mjs'\n" +
          source.join('text.length > limit'),
        resolveDir: resolve('examples/branch/src'),
        loader: 'ts',
      },
      bundle: true,
      external: ['./limit.mjs'],
      format: 'esm',
      platform: 'node',
      minify: true,
      outfile: join(node, 'server/server.mjs'),
    })
    const config = JSON.parse(
      readFileSync('examples/review-vite/app.json', 'utf8'),
    )
    if (!vite) {
      delete config.development
      delete config.services.vite
      config.memoryMiB = services || next ? 512 : 384
      config.editable = []
    }
    config.editable.unshift('limit.mjs')
    writeFileSync(join(node, 'app.json'), JSON.stringify(config))
    function revision(limit, pr) {
      writeFileSync(
        join(node, 'server/limit.mjs'),
        'export const limit = ' + limit + '\n',
      )
      return add(node, pr)
    }
    const base = revision(200, 257)
    const review = revision(199, 258)
    const examples = [{ id: review, base, name: 'Field notes · Node + SQLite' }]
    if (fastapi || django) {
      const python = await writeNotes(join(root, 'fastapi'), true)
      const app = JSON.parse(readFileSync(join(python, 'app.json'), 'utf8'))
      writeFileSync(
        join(python, 'app.json'),
        JSON.stringify({
          version: 1,
          runtime: 'fastapi',
          memoryMiB: 384,
          network: 'offline',
          services: {
            api: {
              argv: app.argv,
              port: app.port,
              paths: app.backend,
              health: '/api/notes',
            },
          },
          preview: { service: 'api', layout: 'split' },
          editable: ['notes.py'],
        }),
      )
      examples.push({
        id: add(python, 259),
        name: 'Field notes · FastAPI + SQLite',
      })
    }
    if (services) {
      const guest =
        process.env.POTTY_REVIEW_COMPAT ||
        execFileSync('nix-build', ['--no-out-link', 'nix/review-compat.nix'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'inherit'],
        }).trim()
      const { writeParcelBoard } =
        await import('../examples/review-compat/build.mjs')
      examples.push({
        id: add(
          writeParcelBoard(join(root, 'board'), guest),
          260,
          'examples/parcel-board',
        ),
        name: 'Parcel board · Vue + Go',
        guide: {
          title: 'Watch a delivery',
          text: 'Choose Scan and Continue for live events from Hono. In Split, open Ports to inspect Go, Hono and Express separately.',
        },
      })
    }
    if (django) {
      const guest =
        process.env.POTTY_REVIEW_DJANGO ||
        execFileSync('nix-build', ['--no-out-link', 'nix/review-django.nix'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'inherit'],
        }).trim()
      const { writeWorkshop } =
        await import('../examples/review-django/project.mjs')
      examples.push({
        id: add(
          await writeWorkshop(join(root, 'workshop'), guest),
          261,
          'examples/clay-club',
        ),
        name: 'Clay Club · Svelte + Django',
        guide: {
          title: 'Reserve a seat',
          text: 'Book a pottery class. In Split, open Ports to inspect the Rust service or restart Django. Reset to restore all nine seats.',
        },
      })
    }
    if (next) {
      const { writeNext } = await import('./review-next.mjs')
      examples.push({
        id: add(
          writeNext(join(root, 'night-shift')),
          262,
          'examples/night-shift',
        ),
        name: 'Night shift · Next.js',
        guide: {
          title: 'Plan an exposure',
          text: 'Wait for the guest to render Orion Nebula, then add an exposure. Choose The Moon for a different server-rendered page. This heavier example takes longer to start.',
        },
      })
    }
    return { review, base, examples }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
