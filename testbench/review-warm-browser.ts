// Synthetic process-free startup comparisons. The restore study is private
// to this test. No production module imports the memory decoder.
import { BaseDisk, createKernel, decodeSnapshot } from 'unkernel/web'
import { digest, GUEST_BUILD } from '../packages/protocol/src/files.ts'
import {
  exactBytes,
  openReviewDisk,
  validateDisk,
} from '../packages/session/src/review-disk.ts'
import { bootWithTemplate } from '../packages/session/src/review-warm.ts'
import type { ReviewDisk } from '../packages/session/src/review-types.ts'

type Memory = {
  compressed: number
  bytes: number
  sha256: string
}
type Fixture = {
  backend: 'node' | 'fastapi'
  disk: ReviewDisk
  template?: Parameters<typeof bootWithTemplate>[1]
  memory?: Memory
}
const maxMemory = 384 * 1024 * 1024
const chunkSize = 65536

// Do not let a small malformed header control Unkernel's allocation size.
// Only the exact single-CPU read-only synthetic image and vsock are allowed.
export function validateMemory(raw: Uint8Array, image: string) {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const length = view.getUint32(8, true)
  const decode = new TextDecoder('utf-8', { fatal: true })
  if (
    decode.decode(raw.subarray(0, 8)) !== 'KWSNAP1\n' ||
    length > 16384 ||
    length + 12 > raw.byteLength
  )
    throw Error('Invalid memory header')
  const header = JSON.parse(decode.decode(raw.subarray(12, 12 + length)))
  const { chunks, devices, disks } = header
  if (
    header.version !== 1 ||
    header.cpus !== 1 ||
    header.memory64 !== false ||
    header.memoryBytes !== maxMemory ||
    header.inputBytes !== 0 ||
    header.ttys !== undefined ||
    !Number.isSafeInteger(chunks) ||
    chunks < 1 ||
    chunks > maxMemory / chunkSize ||
    raw.length !== 12 + length + chunks * (chunkSize + 4) ||
    !Array.isArray(disks) ||
    disks.length !== 1 ||
    disks[0].name !== image ||
    disks[0].stamp !== 'base ' + image ||
    disks[0].gen !== 0 ||
    Object.keys(devices).join(',') !== 'vsock' ||
    Object.keys(devices.vsock).sort().join(',') !== 'guestCid,rxMax'
  )
    throw Error('Incompatible synthetic memory')
  let previous = -1
  for (let offset = 12 + length; offset < raw.length; offset += chunkSize + 4) {
    const index = view.getUint32(offset, true)
    if (index <= previous || index >= maxMemory / chunkSize)
      throw Error('Out-of-order memory page')
    previous = index
  }
}

async function syntheticMemory(memory: Memory, image: string) {
  if (
    !Number.isSafeInteger(memory.bytes) ||
    memory.bytes < 12 ||
    memory.bytes > 128 * 1024 * 1024 ||
    !Number.isSafeInteger(memory.compressed) ||
    memory.compressed < 1 ||
    memory.compressed > 64 * 1024 * 1024
  )
    throw Error('Invalid memory size')
  // Only test-owned, in-memory Playwright fulfillment. The guest memory
  // is never written to disk, mounted in a real server or shipped.
  const compressed = await exactBytes(
    await fetch('/fixture', {
      cache: 'no-store',
      credentials: 'omit',
      mode: 'same-origin',
      redirect: 'error',
    }),
    memory.compressed,
  )
  if ((await digest(compressed)) !== memory.sha256)
    throw Error('Test fixture digest mismatch')
  const plain = new Response(compressed).body!.pipeThrough(
    new DecompressionStream('gzip'),
  )
  const raw = await exactBytes(new Response(plain), memory.bytes)
  validateMemory(raw, image)
  return decodeSnapshot(raw)
}

const programs = {
  node: [
    '/usr/local/bin/node',
    '-e',
    `
    const { DatabaseSync } = require('node:sqlite')
    const db=new DatabaseSync(':memory:')
    require('node:http').createServer((req,res)=>{
      res.end(JSON.stringify(db.prepare('select 1 as ready').get()))
    }).listen(3000,'127.0.0.1')
  `,
  ],
  fastapi: [
    '/usr/local/bin/python3',
    '-c',
    `
import sqlite3, fastapi, uvicorn
db=sqlite3.connect(':memory:')
app=fastapi.FastAPI()
@app.get("/")
async def ready():
    return {"ready":db.execute("select 1").fetchone()[0]}
uvicorn.run(app,host="127.0.0.1",port=3000,http="h11",ws="none",loop="asyncio")
`,
  ],
}

export async function exercise({ backend, disk, template, memory }: Fixture) {
  const kernel = new Uint8Array(await (await fetch('/kernel')).arrayBuffer())
  if ((await digest(kernel)) !== GUEST_BUILD) throw Error('Wrong kernel')
  const t0 = performance.now()
  const plan = validateDisk(disk, (path) => new URL(path, location.origin).href)
  const { base, stats } = openReviewDisk(plan, {
    cache: false,
    prefetch: !template && !memory,
  })
  const machine = {
    kernel,
    distro: new BaseDisk(base),
    worker: false,
    cpus: 1,
    memoryMiB: 384,
  } as const
  const snapshot = memory
    ? await syntheticMemory(memory, disk.sha256)
    : undefined
  const decoded = performance.now()
  const { vm, restored } = snapshot
    ? {
        vm: await createKernel({ ...machine, restore: snapshot }),
        restored: false,
      }
    : await bootWithTemplate(machine, template)
  const booted = performance.now()
  try {
    if (vm.stats().net) throw Error('Expected no guest network')
    if (memory) {
      // Only public identifiers. Caller compares hashes, never records values.
      const probe = await vm.exec('/bin/sh', [
        '-c',
        'cat /proc/sys/kernel/random/boot_id /proc/sys/kernel/random/uuid; if test -w /proc/sys/kernel/random/boot_id; then echo writable; else echo locked; fi',
      ])
      const [boot, uuid, writable] = probe.stdout.trim().split('\n')
      if (
        probe.exitCode !== 0 ||
        !boot ||
        !uuid ||
        boot.length !== 36 ||
        uuid.length !== 36
      )
        throw Error('Guest identity check unavailable')
      return {
        kind: 'memory' as const,
        decodeMs: Math.round(decoded - t0),
        restoreMs: Math.round(booted - decoded),
        probeMs: Math.round(performance.now() - t0),
        boot: await digest(new TextEncoder().encode(boot)),
        uuid: await digest(new TextEncoder().encode(uuid)),
        writable: writable === 'writable',
      }
    }
    const result = await vm.exec('/bin/sh', [
      '-c',
      'setsid "$@" </dev/null >/tmp/test.log 2>&1 &',
      'probe',
      ...programs[backend],
    ])
    if (result.exitCode !== 0) throw Error('Failed to launch test HTTP service')
    while (performance.now() - t0 < 60000) {
      try {
        const response = await vm.fetch('http://localhost:3000/', {
          signal: AbortSignal.timeout(3000),
        })
        if (response.ok && (await response.json()).ready === 1)
          return {
            kind: 'disk' as const,
            primed: restored,
            bootMs: Math.round(booted - t0),
            firstDataMs: Math.round(performance.now() - t0),
            ...stats,
          }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    throw Error('No synthetic API response')
  } finally {
    await vm.stop()
  }
}
