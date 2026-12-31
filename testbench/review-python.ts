// Compare genuine Field notes SQLite requests with entirely local disk reads.
// No host networking, checkpoints, package installs or guest identities.
// See docs/review-python.md for the two Nix inputs and timing boundaries.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { BaseDisk, createKernel } from 'unkernel'
import { writeNotes } from '../examples/branch/build.mjs'
import { packReview } from '../packaging/review.mjs'
import { parseReview } from '../packages/protocol/src/review.ts'
import {
  installReview,
  runServices,
} from '../packages/session/src/review-runtime.ts'
import {
  IMAGE_BLOCK,
  IMAGE_REQUEST,
} from '../packages/session/src/app-limits.ts'

const { values } = parseArgs({
  options: {
    trace: { type: 'boolean' },
    trials: { type: 'string', default: '1' },
    profile: { type: 'boolean' },
  },
})
const trials = Number(values.trials)
assert(Number.isInteger(trials) && trials >= 1 && trials <= 5)
const baseline = process.env.POTTY_FASTAPI_BASE
const alternative = process.env.POTTY_REVIEW_PYTHON
assert(baseline, 'Set POTTY_FASTAPI_BASE to the pinned FastAPI disk')
const pinned = JSON.parse(
  readFileSync('packaging/branch-fastapi-profile.json', 'utf8'),
)
const optimized = JSON.parse(
  readFileSync('packaging/review-python-profile.json', 'utf8'),
)
mkdirSync('.potty-dev', { recursive: true })
assert(lstatSync('.potty-dev').isDirectory())
const work = mkdtempSync(resolve('.potty-dev', 'review-python-'))
const artifact = await (async () => {
  try {
    return packReview(await writeNotes(join(work, 'input'), true))
  } finally {
    rmSync(work, { force: true, recursive: true })
  }
})()
const { manifest, files } = parseReview(artifact)
const service = manifest.services.app!
service.health = '/api/notes'
if (values.trace) service.argv.splice(1, 0, '-X', 'importtime')

// Keep file data out of the report. Start at zero and use the smallest
// fixed gap threshold that fits the 256-request budget.
function plan(blocks: Set<number>) {
  const ordered = [...blocks]
    .map((offset, i) => ({ offset, i }))
    .sort((a, b) => a.offset - b.offset)
  for (let gap = 0; gap <= IMAGE_REQUEST; gap += IMAGE_BLOCK) {
    const groups: { start: number; end: number; i: number }[] = []
    for (const { offset, i } of ordered) {
      const last = groups.at(-1),
        end = offset + IMAGE_BLOCK
      if (
        last &&
        offset - last.end <= gap &&
        end - last.start <= IMAGE_REQUEST
      ) {
        last.end = end
        last.i = Math.min(last.i, i)
      } else groups.push({ start: offset, end, i })
    }
    if (groups.length > 256) continue
    const ranges = groups
      .sort((a, b) => a.i - b.i)
      .map(({ start, end }) => [start, end - start] as const)
    const bytes = ranges.reduce((total, [, length]) => total + length, 0)
    assert(bytes <= 64 * 1024 * 1024)
    return { bytes, ranges }
  }
  throw Error('Read profile exceeds budget')
}
function imports(log: string) {
  const events = [
    ...log.matchAll(/import time:\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\S+)/g),
  ].map(([, own, total, name]) => ({
    name,
    own: Number(own),
    total: Number(total),
  }))
  assert.ok(events.some((e) => e.name === 'fastapi'))
  return {
    modules: events.length,
    selfMicros: events.reduce((sum, e) => sum + e.own, 0),
    slow: events.toSorted((a, b) => b.own - a.own).slice(0, 12),
    cumulative: events.filter((e) =>
      ['fastapi', 'sqlite3', 'pydantic', 'uvicorn', 'asyncio'].includes(
        e.name!,
      ),
    ),
  }
}

async function probe(path: string) {
  const image = readFileSync(join(path, 'base.erofs'))
  const identity = hash('sha256', image)
  const profile = path === baseline ? pinned : optimized
  assert.equal(identity, profile.sha256)
  assert.equal(image.length, profile.bytes)
  const blocks = new Set<number>()
  let reads = 0
  const distro = new BaseDisk({
    size: image.length,
    identity,
    read(offset, length) {
      reads++
      for (let i = offset; i < offset + length; i += IMAGE_BLOCK) blocks.add(i)
      return image.subarray(offset, offset + length)
    },
  })
  const start = performance.now()
  const vm = await createKernel({
    worker: false,
    distro,
    memoryMiB: 384,
    cpus: 1,
  })
  try {
    assert.equal(vm.stats().net, undefined)
    await installReview(vm, files)
    const staged = performance.now()
    await runServices(vm, manifest, false)
    const url = 'http://localhost:3000/api/'
    const first = await vm.fetch(url + 'notes', {
      signal: AbortSignal.timeout(10000),
    })
    assert.equal(first.status, 200)
    const body = await first.json()
    const ready = performance.now()
    assert.match(body.server, /FastAPI .*Python .*linux aarch64/)
    assert.equal(body.notes.length, 3)
    assert.equal(body.notes[2].text, 'Call Ana')
    const proposed = plan(blocks)
    const result = {
      identity,
      imageBytes: image.length,
      reads,
      diskBytes: blocks.size * IMAGE_BLOCK,
      profiledBytes: proposed.bytes,
      profiledReads: proposed.ranges.length,
      readyMs: Math.round(ready - start),
      servicesMs: Math.round(ready - staged),
      server: body.server,
    }
    const good = await vm.fetch(url + 'notes', {
      method: 'POST',
      body: JSON.stringify({ text: 'Synthetic note' }),
    })
    assert.equal(good.status, 200)
    assert.equal((await good.json()).notes[3].text, 'Synthetic note')
    const bad = await vm.fetch(url + 'notes', {
      method: 'POST',
      body: JSON.stringify({ text: 'x'.repeat(201) }),
    })
    assert.equal(bad.status, 400)
    await bad.text()
    const echo = await vm.fetch(url + 'echo', {
      method: 'POST',
      body: Uint8Array.of(0, 254, 1),
    })
    assert.deepEqual(
      new Uint8Array(await echo.arrayBuffer()),
      Uint8Array.of(0, 254, 1),
    )
    const stream = await vm.fetch(url + 'ticks', {
      signal: AbortSignal.timeout(10000),
    })
    const reader = stream.body!.getReader()
    assert.match(new TextDecoder().decode((await reader.read()).value), /^tick/)
    await reader.cancel()
    if (values.profile)
      return { sha256: identity, bytes: image.length, ranges: proposed.ranges }
    if (values.trace) {
      const log = await vm.exec('/bin/cat', ['/tmp/potty-app.log'], {
        maxBuffer: 262144,
      })
      assert.equal(log.exitCode, 0)
      return { ...result, imports: imports(log.stdout) }
    }
    return result
  } finally {
    await vm.stop()
  }
}
if (values.profile) {
  assert(!values.trace && trials === 1)
  console.log(JSON.stringify(await probe(alternative ?? baseline)))
} else {
  for (let i = 0; i < trials; i++) {
    const runs = alternative ? [baseline, alternative] : [baseline]
    if (i % 2) runs.reverse()
    for (const path of runs)
      console.log(
        JSON.stringify({
          trial: i + 1,
          sample: path === baseline ? 'pinned' : 'candidate',
          ...(await probe(path)),
        }),
      )
  }
}
