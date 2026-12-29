// Regenerate only for a reviewed nix/branch.nix base. Packaging itself never
// boots Linux or runs the app. The profile contains disk offsets, no file data.
import { hash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  IMAGE_BLOCK,
  IMAGE_REQUEST,
} from '../packages/session/src/app-limits.ts'

const node = '/usr/local/bin/node'

const python = '/usr/local/bin/python3'

export function imagePrefetch(
  executable,
  imageHash,
  nodeProfile,
  pythonProfile,
) {
  if (executable === node && imageHash === nodeProfile.sha256)
    return nodeProfile
  if (executable === python && imageHash === pythonProfile.sha256)
    return pythonProfile
}

// Merge nearby reads within one HTTP cache block. Python loads hundreds
// of small modules. Bridging gaps up to 32 KiB keeps its trace under 256
// requests. Order by first use in batches so adjacent reads can race.
function ranges(blocks, gap) {
  const runs = []
  for (const [offset, order] of [...blocks].sort(([a], [b]) => a - b)) {
    const last = runs.at(-1)
    if (
      last &&
      last.offset + last.length + gap >= offset &&
      Math.floor(last.offset / IMAGE_REQUEST) ===
        Math.floor(offset / IMAGE_REQUEST)
    ) {
      last.length = offset + IMAGE_BLOCK - last.offset
      last.order = Math.min(last.order, order)
    } else runs.push({ offset, length: IMAGE_BLOCK, order })
  }
  return runs
    .sort((a, b) => a.order - b.order)
    .map(({ offset, length }) => [offset, length])
}

async function trace(image, fastapi) {
  const { BaseDisk, createKernel } = await import('unkernel/web')
  const blocks = new Map()
  const sha256 = hash('sha256', image)
  const distro = new BaseDisk({
    identity: sha256,
    size: image.length,
    read(offset, length) {
      for (let i = offset; i < offset + length; i += IMAGE_BLOCK)
        if (!blocks.has(i))
          blocks.set(i, Math.floor((blocks.size * IMAGE_BLOCK) / IMAGE_REQUEST))
      return image.subarray(offset, offset + length)
    },
  })
  const kernel = readFileSync(
    new URL(import.meta.resolve('unkernel/unkernel.wasm')),
  )
  const vm = await createKernel({
    kernel,
    distro,
    worker: false,
    cpus: 1,
    memoryMiB: 384,
  })
  try {
    // No application archive, host mount, network backend or saved checkpoint.
    // Load the runtime's HTTP and SQLite paths. The Python probe only
    // configures Uvicorn. The Node probe makes one guest-loopback request.
    const result = fastapi
      ? await vm.exec(python, [
          '-c',
          `
import fastapi, sqlite3, uvicorn
app = fastapi.FastAPI(openapi_url=None)
db = sqlite3.connect(':memory:')
@app.get("/")
async def values():
    return dict(value=db.execute("SELECT 1").fetchone()[0])
config = uvicorn.Config(app, host="127.0.0.1", loop="asyncio",
                        http="h11", ws="none", lifespan="off")
config.load()
`,
        ])
      : await vm.exec(node, [
          '--input-type=module',
          '--eval',
          `
      import http from 'node:http'
      import { DatabaseSync } from 'node:sqlite'
      const db = new DatabaseSync(':memory:')
      const server = http.createServer((_, res) =>
        res.end(JSON.stringify(db.prepare('SELECT 1').get())),
      )
      server.listen(3000, '127.0.0.1', () =>
        http.get('http://127.0.0.1:3000/', (res) => {
          res.on('end', () => server.close())
          res.resume()
        }),
      )
      `,
        ])
    if (result.exitCode !== 0) throw Error('Cannot profile the guest runtime')
    const runs = ranges(blocks, fastapi ? 8 * IMAGE_BLOCK : 0)
    if (
      runs.length > 256 ||
      runs.reduce((n, [, size]) => n + size, 0) > 64 * 1024 * 1024
    )
      throw Error('Trace exceeds the guest prefetch budget.')
    return { sha256, bytes: image.length, ranges: runs }
  } finally {
    await vm.stop()
  }
}

if (import.meta.main) {
  const fastapi = process.argv[2] === '--fastapi'
  const key = fastapi ? 'POTTY_FASTAPI_BASE' : 'POTTY_BRANCH_BASE'
  const base = process.env[key]
  if (!base) throw Error('Set ' + key + ' to the reviewed Nix image')
  const image = readFileSync(join(base, 'base.erofs'))
  console.log(JSON.stringify(await trace(image, fastapi)))
}
