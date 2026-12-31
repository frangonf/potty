// Verify the actual packaged artifact against an isolated offline guest.
// All HTTP and WebSocket traffic stays on the guest's loopback interface.
import assert from 'node:assert/strict'
import { trustedImage } from '../packaging/review-images.mjs'
import { on } from 'node:events'
import { serveWebSocket } from '../packages/session/src/review-ws.ts'
import { BaseDisk, createKernel } from 'unkernel'
import { packReview } from '../packaging/review.mjs'
import { parseReview } from '../packages/protocol/src/review.ts'
import {
  installReview,
  runServices,
} from '../packages/session/src/review-runtime.ts'

const {
  image,
  profile: { sha256: identity },
} = trustedImage('vite')
const distro = new BaseDisk({
  size: image.length,
  identity,
  read: (offset, length) => image.subarray(offset, offset + length),
})
const artifact = packReview('dist/review-vite-app')
const { manifest, files } = parseReview(artifact)
assert.equal(manifest.development, 'vite')
assert.equal(
  files.some((f) => f.path.includes('node_modules')),
  false,
)
const started = performance.now()
const vm = await createKernel({
  worker: false,
  cpus: 1,
  memoryMiB: manifest.memoryMiB,
  distro,
})
try {
  await installReview(vm, files)
  const owner = await runServices(vm, manifest, true)
  const readyMs = Math.round(performance.now() - started)
  async function get(path: string) {
    const response = await vm.fetch('http://localhost:5173' + path, {
      signal: AbortSignal.timeout(30000),
    })
    const body = await response.text()
    assert.equal(response.status, 200, path + ' ' + body.slice(0, 200))
    return body
  }
  assert.match(await get('/'), /\/@vite\/client/)
  assert.match(await get('/api/notes'), /Check the north fence/)
  const client = await get('/@vite/client')
  const token = client.match(/const wsToken = ["']([^"']+)["']/)?.[1]
  assert.ok(token)
  assert.ok(client.includes('/__vite_hmr'))
  const env = client.match(/import "(\/@fs\/opt\/vite\/[^"]+env\.mjs)"/)?.[1]
  assert.ok(env)
  assert.ok((await get(env)).length)
  assert.ok((await get('/react.js')).length)
  assert.match(await get('/main.jsx'), /import.meta.hot.accept/)
  assert.match(await get('/Card.jsx'), /Field notes/)
  const { port1, port2 } = new MessageChannel()
  const abort = new AbortController()
  const events = on(port2, 'message', { signal: AbortSignal.timeout(60000) })
  async function next() {
    const { value } = await events.next()
    return value![0]
  }
  async function payload() {
    const message = await next()
    assert.equal(message.type, 'data')
    port2.postMessage({ type: 'ack' })
    return JSON.parse(message.data)
  }
  async function update() {
    const { type, updates } = await payload()
    assert.equal(type, 'update')
    assert.equal(updates[0].type, 'js-update')
    assert.equal(updates[0].acceptedPath, '/Card.jsx')
  }
  try {
    serveWebSocket(
      vm,
      5173,
      '/__vite_hmr?token=' + encodeURIComponent(token),
      ['vite-hmr'],
      port1,
      abort.signal,
    )
    assert.deepEqual(await next(), { type: 'open', protocol: 'vite-hmr' })
    assert.equal((await payload()).type, 'connected')
    const source = (await owner.files()).find((f) => f.path === 'Card.jsx')!
    const changed = new TextDecoder()
      .decode(source.bytes)
      .replace('Field notes', 'Updated notes')
    const edit = performance.now()
    await owner.write('Card.jsx', new TextEncoder().encode(changed))
    await update()
    const hmrMs = Math.round(performance.now() - edit)
    assert.match(await get('/Card.jsx?t=' + Date.now()), /Updated notes/)
    const shell = await vm.exec(
      '/bin/sh',
      ['-ec', "sed -i 's/Updated notes/Shell edit/' Card.jsx"],
      { cwd: '/tmp/potty-app', signal: AbortSignal.timeout(10000) },
    )
    assert.equal(shell.exitCode, 0)
    await update()
    assert.match(await get('/Card.jsx?t=' + Date.now()), /Shell edit/)
    console.log(
      JSON.stringify({
        identity,
        imageBytes: image.length,
        artifactBytes: artifact.length,
        readyMs,
        hmrMs,
      }),
    )
  } finally {
    abort.abort()
    await events.return?.()
    port2.close()
  }
} finally {
  await vm.stop()
}
