// A real, isolated ARM64 guest and the production authorization service.
// The HTTPS transport is always replaced. Only the test login proxy uses
// a host socket, to its own ephemeral loopback listener.
import assert from 'node:assert/strict'
import { trustedImage } from '../packaging/review-images.mjs'
import { hash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { BaseDisk, createKernel } from 'unkernel/web'
import { GUEST_BUILD } from '../packages/protocol/src/files.ts'
import {
  listReviewEgress,
  openReviewEgress,
} from '../packages/session/src/review-egress.ts'
import { createReviewEgress } from '../packages/session/src/review-egress-backend.ts'
import { createReviewGateway } from '../services/review-gateway/server.ts'

const {
  image,
  profile: { sha256: sha },
} = trustedImage('node')
const kernel = readFileSync(
  new URL(import.meta.resolve('unkernel/unkernel.wasm')),
)
assert.equal(hash('sha256', kernel), GUEST_BUILD)
const distro = new BaseDisk({
  identity: sha,
  size: image.length,
  read: (start, length) => image.subarray(start, start + length),
})
const origin = 'https://owner.invalid'
const proxyKey = randomBytes(32).toString('hex')
const expiresAt = Date.now() + 300000
const metadata = JSON.stringify({
  version: 1,
  repository: 'test/project',
  pr: 7,
  sha: 'a'.repeat(40),
  digest: hash('sha256', 'synthetic'),
  bytes: 9,
  expiresAt,
  visibility: 'private',
})
const review = hash('sha256', metadata)
const target = {
  kind: 'https',
  hostname: 'api.example.org',
  address: '93.184.216.34',
  port: 443,
}
const hanging = Promise.withResolvers<AbortSignal>()
const gateway = createReviewGateway({
  policy: {
    version: 1,
    origin,
    services: [
      {
        id: 'weather',
        service: 'egress',
        review,
        users: ['alice'],
        path: '/public',
        target,
        allowWrites: false,
        ttlSeconds: 240,
        maxActive: 2,
        maxCalls: 5,
        maxUpload: 1,
        maxDownload: 1024,
        timeoutMs: 10000,
      },
    ],
  },
  proxyKey,
  expires: (id) => (id === review ? expiresAt : 0),
  async https(dest, input) {
    assert.deepEqual(dest, target)
    assert.deepEqual([...input.headers], [])
    if (input.url === 'http://localhost/public/wait') {
      hanging.resolve(input.signal)
      await once(input.signal, 'abort')
      throw Error('Revoked')
    }
    assert.equal(input.url, 'http://localhost/public/value')
    return new Response('synthetic', {
      headers: { 'set-cookie': 'hidden', 'content-type': 'text/plain' },
    })
  },
})
gateway.server.listen(0, '127.0.0.1')
await once(gateway.server, 'listening')
const addr = gateway.server.address()
assert.ok(addr && typeof addr === 'object')
const port = addr.port
async function send(path: string, init: RequestInit) {
  if (path === '/reviews/' + review + '.json') return new Response(metadata)
  assert.ok(path.startsWith('/review-gateway/'))
  return new Promise<Response>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        agent: false,
        signal: init.signal ?? undefined,
        headers: {
          ...Object.fromEntries(new Headers(init.headers)),
          host: new URL(origin).host,
          origin,
          'sec-fetch-site': 'same-origin',
          'x-potty-reviewer': 'alice',
          authorization: 'Bearer ' + proxyKey,
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (data) => chunks.push(data))
        res.on('error', reject)
        res.on('end', () =>
          resolve(
            new Response(
              res.statusCode === 204 ? null : Buffer.concat(chunks),
              {
                status: res.statusCode,
                headers: res.headers as Record<string, string>,
              },
            ),
          ),
        )
      },
    )
    req.on('error', reject)
    req.end()
  })
}

const layer = createReviewEgress()
let guest: Awaited<ReturnType<typeof createKernel>> | undefined
try {
  guest = await createKernel({
    kernel,
    distro,
    cpus: 1,
    memoryMiB: 384,
    worker: false,
    net: layer.backend,
  })
  const get = async (
    path: string,
    method = 'GET',
    host = 'weather.egress.invalid',
  ) => {
    const result = await guest!.exec(
      '/usr/local/bin/node',
      [
        '--input-type=module',
        '-e',
        `
      import http from 'node:http'
      const [host,path,method] = process.argv.slice(1)
      const req = http.request({host,path,method,agent:false},res=>{
        let body = ''
        res.on('data',part=>body+=part)
        res.on('end',()=>console.log(res.statusCode,body,res.headers['set-cookie']??'clean'))
      })
      req.on('error',error=>console.log(error.code ?? error.message))
      req.setTimeout(8000,()=>req.destroy(Error('timeout')))
      req.end()
    `,
        host,
        path,
        method,
      ],
      { signal: AbortSignal.timeout(60000), maxBuffer: 1024 },
    )
    assert.equal(result.exitCode, 0, result.stderr)
    return result.stdout.trim()
  }
  assert.equal(await get('/public/value'), 'ENOTFOUND')
  const [offer] = await listReviewEgress(review, { send })
  assert.ok(offer)
  const grant = await openReviewEgress(review, offer, { send })
  try {
    layer.attach({
      host: grant.host,
      path: grant.path,
      expiresAt: grant.expiresAt,
      channel: grant.take(),
    })
    assert.equal(await get('/public/value'), '200 synthetic clean')
    const shell = await guest.exec(
      '/bin/sh',
      ['-ec', 'wget -qO- http://weather.egress.invalid/public/value'],
      { signal: AbortSignal.timeout(20000), maxBuffer: 1024 },
    )
    assert.equal(shell.exitCode, 0, shell.stderr)
    assert.equal(shell.stdout, 'synthetic')
    assert.equal(await get('/private'), 'ECONNRESET')
    assert.equal(await get('/public/value', 'POST'), 'ECONNRESET')
    assert.equal(
      await get('/public/value', 'GET', 'unapproved.invalid'),
      'ENOTFOUND',
    )
    assert.equal(gateway.stats().calls, 2)
    const active = get('/public/wait')
    const signal = await Promise.race([
      hanging.promise,
      active.then(() => {
        throw Error('Missing active request')
      }),
    ])
    await grant.close()
    assert.equal(await active, 'ECONNRESET')
    assert.equal(signal.aborted, true)
    assert.equal(await get('/public/value'), 'ENOTFOUND')
    assert.deepEqual(gateway.stats(), { calls: 3, active: 0, grants: 0 })
    console.log(
      'Isolated Linux: opt-in, allowed GET, blocked paths, methods and names, active revocation and cleanup verified',
    )
  } finally {
    await grant.close()
  }
} finally {
  layer.revoke()
  await guest?.stop()
  gateway.close()
  gateway.server.closeAllConnections()
}
