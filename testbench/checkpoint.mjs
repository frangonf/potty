import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  createKernel,
  MemoryFs,
  encodeSnapshot,
  decodeSnapshot,
} from 'unkernel/web'

// An offline, synthetic guest only. Snapshot bytes may hold secrets and
// stay in this process. No directories, network, or disk images are attached.
const kernel = readFileSync(
  new URL(import.meta.resolve('unkernel/unkernel.wasm')),
)
const config = { kernel, cpus: 1, memoryMiB: 192, worker: false }
const now = () => Math.round(performance.now())

async function checkpoint() {
  const work = new MemoryFs()
  const vm = await createKernel(config)
  try {
    await vm.mount('/work', work, { inodes: 'path' })
    const tty = await vm.spawn(
      '/bin/sh',
      [
        '-ec',
        `
      read count
      echo base > item
      echo guest > /tmp/marker
      echo ready
      read step
      read initial < item
      read marker < /tmp/marker
      count=$((count + step))
      echo "$$ $initial $marker $count"
      echo "$count" > item
      echo branch > /tmp/marker
    `,
      ],
      { cwd: '/work', detachable: true },
    )
    assert.ok(tty.sessionId)
    await tty.write('40\n')
    const reader = tty.output.getReader()
    let out = ''
    while (!out.includes('ready')) {
      const { value, done } = await reader.read()
      assert.equal(done, false)
      out += new TextDecoder().decode(value)
    }
    const start = now()
    let image, copy
    // A snapshot records the mount. Copy its contents separately
    // while the guest is parked, before committing to stop the original.
    await vm.snapshot({
      commit(snapshot) {
        copy = work.readFile('/item')
        image = encodeSnapshot(snapshot)
      },
    })
    console.log({ snapshotMs: now() - start, bytes: image.length })
    return { image, copy, pid: tty.pid }
  } finally {
    await vm.stop()
  }
}

async function branch({ image, copy, pid }, step, marker = 'base') {
  const start = now()
  const restore = decodeSnapshot(image)
  assert.equal(restore.ttys.length, 1)
  const fs = new MemoryFs({ item: copy.slice() })
  const vm = await createKernel({
    ...config,
    restore,
    mounts: { '/work': { fs, inodes: 'path' } },
  })
  try {
    const tty = await vm.attach(restore.ttys[0], { replay: false })
    assert.equal(tty.pid, pid)
    const output = new Response(tty.output).text()
    await tty.write(step + '\n')
    const [exit, text] = await Promise.all([tty.ended, output])
    assert.deepEqual(exit, { type: 'exit', code: 0 })
    const expected = 40 + step
    assert.equal(
      text.trim().split('\n').at(-1),
      pid + ' ' + marker + ' guest ' + expected,
    )
    assert.equal(fs.readText('/item'), expected + '\n')
    console.log({ restoreAndRunMs: now() - start, result: expected })
  } finally {
    await vm.stop()
  }
}

const limit = setTimeout(() => {
  throw Error('Timed out waiting for the synthetic guest')
}, 30000)
try {
  const saved = await checkpoint()
  for (const step of [2, 3]) await branch(saved, step)
  // Negative control. A matching mount path alone does not bind file bytes.
  await branch(
    { ...saved, copy: new TextEncoder().encode('fake\n') },
    4,
    'fake',
  )
} finally {
  clearTimeout(limit)
}
