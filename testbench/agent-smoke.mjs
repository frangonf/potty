// Optional private smoke. Supply a trusted Alpine image and the matching ARM64
// CLI. No external API, account or model is involved.
import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createReadStream, mkdtempSync, rmSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { repo } from '../packaging/portable.mjs'
import assert from 'node:assert/strict'
const [distro, tool] = process.argv.slice(2)
if (!distro || !tool) throw Error('Usage: bench:agent ALPINE_EROFS CODEX_ARM64')
const hash = createHash('sha256')
for await (const b of createReadStream(tool)) hash.update(b)
const sha256 = hash.digest('hex')
const root = join(repo, 'packages/session/dist')
const files = new Map([
  ['/alpine.erofs', distro],
  ['/codex', tool],
])
for (const path of [
  'index.mjs',
  'guest.mjs',
  'guest/worker.mjs',
  'guest/unkernel.wasm',
  'guest/ghostty.wasm',
])
  files.set('/' + path, join(root, path))
// Terminate Wisp CONNECT locally. No network request can leave this fake socket.
const wispFixture = `
globalThis.WebSocket=class {
 constructor(url) {
   if(url!=='wss://proxy.invalid/wisp/')throw Error('Unexpected proxy')
   queueMicrotask(()=>this.onmessage({data:Uint8Array.of(3,0,0,0,0,8,0,0,0).buffer}))
 }
 send(frame){
   if(frame[0]!==1)return
   console.log('WISP '+new TextDecoder().decode(frame.subarray(8))+':'+(frame[6]+256*frame[7]))
   queueMicrotask(()=>this.onmessage({data:Uint8Array.of(4,...frame.slice(1,5),68).buffer}))
 }
 close(){}
}
`
const server = createServer((req, res) => {
  if (req.url === '/guest/worker.mjs') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' })
    res.write(wispFixture)
    createReadStream(files.get(req.url)).pipe(res)
    return
  }
  if (req.url === '/')
    return res
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end('<title>Local guest test</title>')
  const file = files.get(req.url.split('?')[0])
  if (!file || !['GET', 'HEAD'].includes(req.method))
    return res.writeHead(404).end()
  const size = statSync(file).size
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '')
  const start = range ? Number(range[1]) : 0,
    end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1
  if (start > end) return res.writeHead(416).end()
  if (range)
    res.setHeader('content-range', 'bytes ' + start + '-' + end + '/' + size)
  res.writeHead(range ? 206 : 200, {
    'Content-Type': file.endsWith('.mjs')
      ? 'text/javascript'
      : file.endsWith('.wasm')
        ? 'application/wasm'
        : 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start + 1,
  })
  if (req.method === 'HEAD') return res.end()
  const stream = createReadStream(file, { start, end })
  res.on('close', () => stream.destroy())
  stream.pipe(res)
})
const profile = mkdtempSync('/tmp/potty-agent-')
let browser
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: {
      HOME: profile,
      TMPDIR: profile,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
    },
    args: ['--no-proxy-server'],
  })
  const page = await browser.newPage()
  const origin = 'http://127.0.0.1:' + server.address().port
  await page.route('**/*', (r) =>
    new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
  )
  const connects = []
  page.on('console', (m) => {
    if (m.text().startsWith('WISP ')) connects.push(m.text())
    console.log(m.text().slice(0, 200))
  })
  await page.goto(origin)
  const result = await page.evaluate(async (sha256) => {
    const { createGuest } = await import('/guest.mjs')
    const workspace = await createGuest({
      assets: '/guest/',
      memoryMiB: 1024,
      proxy: { url: 'wss://proxy.invalid/wisp/', hosts: ['api.example.org'] },
      distro: '/alpine.erofs',
      tools: [{ name: 'codex', url: '/codex', sha256 }],
    })
    console.log('Alpine booted, agent installed')
    try {
      let output = ''
      const end = Promise.withResolvers()
      await workspace.create(
        (m) => {
          if (m.type === 'snapshot')
            output = m.snapshot.visibleLines
              .map((l) => l.text)
              .join('\n')
              .trim()
          if (m.type === 'exit') end.resolve({ code: m.exitCode, output })
          if (m.type === 'error') end.reject(Error(m.message))
        },
        { name: 'Codex', argv: ['/tmp/potty-bin/codex', '--version'] },
      )
      const result = await Promise.race([
        end.promise,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(Error('CLI timeout ' + output.slice(-200))),
            90000,
          ),
        ),
      ])
      for (const host of ['other.example.org', 'api.example.org']) {
        const done = Promise.withResolvers()
        await workspace.create(
          (m) => {
            if (m.type === 'exit') done.resolve()
            if (m.type === 'error') done.reject(Error(m.message))
          },
          {
            argv: [
              '/bin/busybox',
              'wget',
              '-T',
              '5',
              '-O',
              '/dev/null',
              'https://' + host + '/',
            ],
          },
        )
        await Promise.race([
          done.promise,
          new Promise((_, reject) =>
            setTimeout(() => reject(Error('Proxy test timeout')), 20000),
          ),
        ])
      }
      return result
    } finally {
      await workspace.dispose()
    }
  }, sha256)
  console.log(result)
  assert.equal(result.code, 0)
  assert.ok(
    connects.length &&
      connects.every((target) => target === 'WISP api.example.org:443'),
  )
  assert.match(result.output, /\d+\.\d+\.\d+/)
} finally {
  await browser?.close()
  server.close()
  server.closeAllConnections()
  rmSync(profile, { recursive: true, force: true })
}
