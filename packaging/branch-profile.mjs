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

export function nodePrefetch(executable, imageHash, profile) {
  if (executable === node && imageHash === profile.sha256) return profile
}

// Merge adjacent reads within one HTTP cache block. Order by first use
// in batches so neighboring reads can finish in either order.
function ranges(blocks) {
  const runs = []
  for (const [offset, order] of [...blocks].sort(([a], [b]) => a - b)) {
    const last = runs.at(-1)
    if (
      last &&
      last.offset + last.length === offset &&
      offset % IMAGE_REQUEST !== 0
    ) {
      last.length += IMAGE_BLOCK
      last.order = Math.min(last.order, order)
    } else runs.push({ offset, length: IMAGE_BLOCK, order })
  }
  return runs
    .sort((a, b) => a.order - b.order)
    .map(({ offset, length }) => [offset, length])
}

async function trace(image) {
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
    // Load the Node HTTP and SQLite paths with one guest-loopback request.
    const result = await vm.exec(node, [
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
    if (result.exitCode !== 0) throw Error('Cannot profile the Node guest')
    return { sha256, bytes: image.length, ranges: ranges(blocks) }
  } finally {
    await vm.stop()
  }
}

if (import.meta.main) {
  const base = process.env.POTTY_BRANCH_BASE
  if (!base) throw Error('Set POTTY_BRANCH_BASE to the reviewed Nix image')
  const image = readFileSync(join(base, 'base.erofs'))
  console.log(JSON.stringify(await trace(image)))
}
