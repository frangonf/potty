// Test-only transport across Playwright's local control pipe. The reviewed
// program and its browser never share this process, page or storage.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium, type Browser } from 'playwright-core'
import type { PrivateServiceOptions } from '../packages/network/src/connect-private.ts'

type Client = PrivateServiceOptions['client']
const target = '100.99.0.2'
const port = 8080
const payload = 4194304

export async function startRelay(home: string) {
  const root = resolve('dist/netbird-lab')
  const site = join(home, 'mesh-site')
  const profile = join(home, 'mesh-client')
  mkdirSync(profile, { mode: 0o700 })
  mkdirSync(site, { mode: 0o700 })
  cpSync('packages/netbird/dist', join(site, 'potty'), { recursive: true })
  writeFileSync(
    join(site, 'index.html'),
    '<!doctype html><title>Test client</title>',
  )
  const env = {
    HOME: profile,
    TMPDIR: profile,
    PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8',
  }
  const child = spawn(
    join(root, 'lab'),
    [site, join(root, 'target.wasm'), 'permitted'],
    {
      env,
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  )
  const ready = Promise.withResolvers<string[]>()
  const timer = setTimeout(
    () => ready.reject(Error('Relay lab timed out')),
    10000,
  )
  const lines: string[] = []
  const output = createInterface({ input: child.stdout })
  output.on('line', (line) => {
    if (line.startsWith('https://127.0.0.1:')) ready.resolve(line.split(' '))
    else if (
      /^(registered [12]|sync [12]|relay|\/ws-proxy\/(management|signal))$/.test(
        line,
      )
    )
      lines.push(line)
  })
  child.once('error', ready.reject)
  const exited = new Promise<void>((done) =>
    child.once('close', () => {
      ready.reject(Error('Relay lab stopped'))
      done()
    }),
  )
  let browser: Browser | undefined
  let release: (() => Promise<void>) | undefined
  async function close() {
    clearTimeout(timer)
    try {
      await release?.()
    } finally {
      try {
        await browser?.close()
      } finally {
        child.kill()
        await exited
        output.close()
      }
    }
  }
  try {
    const [origin, hash] = await ready.promise
    clearTimeout(timer)
    assert(origin && /^https:\/\/127\.0\.0\.1:\d+$/.test(origin))
    assert(hash && /^[A-Za-z0-9+/]{43}=$/.test(hash))
    browser = await chromium.launch({
      executablePath: process.env.CHROME,
      env,
      args: [
        '--ignore-certificate-errors-spki-list=' + hash,
        '--no-proxy-server',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      ],
    })
    const page = await browser.newPage()
    const errors: string[] = []
    let relayBytes = 0
    page.on('pageerror', () => errors.push('Mesh client error'))
    page.on('request', (req) => {
      if (new URL(req.url()).origin !== origin)
        errors.push('Unexpected request origin')
    })
    page.on('websocket', (ws) => {
      const url = new URL(ws.url())
      if (url.origin !== origin.replace('https:', 'wss:'))
        errors.push('Unexpected transport')
      if (url.pathname === '/relay')
        ws.on('framereceived', ({ payload }) => {
          relayBytes += Buffer.byteLength(payload)
        })
    })
    await page.goto(origin)
    const listening = page.waitForEvent('console', {
      predicate: (m) => m.text() === 'target listening',
      timeout: 30000,
    })
    const [peer] = await Promise.all([
      page.evaluateHandle(async (module) => {
        const {
          createNetbird,
        }: typeof import('../packages/netbird/src/index.ts') = await import(
          module
        )
        const worker = new Worker('/target.mjs', { type: 'module' })
        const client = createNetbird({
          assets: '/potty/',
          managementURL: location.origin,
          setupKey: '00000000-0000-4000-8000-000000000001',
        })
        await client.connect()
        return { client, worker }
      }, '/potty/index.mjs'),
      listening,
    ])
    release = async () => {
      await peer.evaluate(async ({ client, worker }) => {
        worker.terminate()
        await client.close()
      })
      await peer.dispose()
    }
    const subscribers = new Set<Parameters<Client['onStatus']>[0]>()
    let connected = false
    await page.exposeFunction('updateMeshState', (ok: boolean) => {
      connected = ok
      for (const listener of subscribers)
        listener(ok ? { management: true, synced: true } : null)
    })
    await peer.evaluate(({ client }) => {
      const report = (
        globalThis as unknown as { updateMeshState(ok: boolean): void }
      ).updateMeshState
      client.onStatus((s) =>
        report(!!s?.management && s.synced && s.connected === 1),
      )
    })
    async function status() {
      const state = await peer.evaluate(async ({ client }, address) => {
        const s = await client.status()
        return {
          management: s.management,
          synced: s.synced,
          ok:
            s.ip === '100.99.0.1' &&
            s.signal &&
            s.peers === 1 &&
            s.connected === 1 &&
            client.allows(address),
        }
      }, target)
      connected = state.ok && state.management && state.synced
      assert(connected, 'Expected one healthy private peer')
      return { management: state.management, synced: state.synced }
    }
    for (let i = 0; i < 100; i++) {
      try {
        await status()
        break
      } catch {
        await sleep(150)
      }
    }
    await status()
    const before = relayBytes
    const dials: { sent: number; received: number; closed: boolean }[] = []
    let paused = 0
    let aborted = 0
    const client: Client = {
      allows: (ip) => connected && ip === target,
      status,
      onStatus(fn) {
        subscribers.add(fn)
        return () => {
          subscribers.delete(fn)
        }
      },
      async dial({ host, port: requested, protocol, signal }) {
        assert(
          connected &&
            host === target &&
            requested === port &&
            protocol === 'tcp' &&
            signal,
        )
        signal.throwIfAborted()
        const socket = await peer.evaluateHandle(
          ({ client }, { host, port }) =>
            client.dial({
              host,
              port,
              protocol: 'tcp',
              signal: AbortSignal.timeout(10000),
            }),
          { host, port },
        )
        const record = { sent: 0, received: 0, closed: false }
        dials.push(record)
        const hold = dials.length > 1
        let request = Buffer.alloc(0)
        return {
          async write(chunk) {
            signal.throwIfAborted()
            assert(!record.sent && request.length + chunk.length <= 2048)
            request = Buffer.concat([request, chunk])
            const text = request.toString('latin1')
            const blank = text.indexOf('\r\n\r\n')
            if (blank === -1) return
            assert(text.startsWith('GET /payload HTTP/1.'))
            // The first blank line ends the request. No body follows it.
            assert.equal(text.slice(blank), '\r\n\r\n')
            assert(/^host: 100\.99\.0\.2:8080\r$/im.test(text))
            assert(
              !/^(?:authorization|cookie|origin|referer|x-potty-[^:]*):/im.test(
                text,
              ),
            )
            record.sent = request.length
            await socket.evaluate(
              (s, data) => s.write(Uint8Array.from(data)),
              [...request],
            )
          },
          async read() {
            signal.throwIfAborted()
            // Deterministic backpressure after real target bytes have flowed.
            // Only cancellation can release this pending read.
            if (hold && record.received >= 65536) {
              paused++
              await new Promise<void>((resolve) =>
                signal.addEventListener('abort', () => resolve(), {
                  once: true,
                }),
              )
              aborted++
              return null
            }
            const encoded = await socket.evaluate(async (s) => {
              const data = await s.read()
              if (data === null) return null
              if (data.length > 65536) throw Error('Oversized mesh read')
              return (data as Uint8Array & { toBase64(): string }).toBase64()
            })
            if (encoded === null) return null
            const bytes = Buffer.from(encoded, 'base64')
            record.received += bytes.length
            return bytes
          },
          end: () => socket.evaluate((s) => s.end()),
          close() {
            void socket
              .evaluate(async (s, held) => {
                s.close()
                if (!held) return
                // The SDK starts worker cleanup asynchronously. Verify the
                // caller can no longer consume bytes from a revoked socket.
                try {
                  await s.read()
                } catch (error) {
                  if (
                    error instanceof Error &&
                    'code' in error &&
                    error.code === 'CLOSED'
                  )
                    return
                  throw error
                }
                throw Error('Read succeeded after revocation')
              }, hold)
              .then(async () => {
                await socket.dispose()
                record.closed = true
              })
              .catch(() => errors.push('Socket did not close'))
          },
        }
      },
    }
    return {
      client,
      dials,
      close,
      get paused() {
        return paused
      },
      get relayBytes() {
        return relayBytes - before
      },
      get closed() {
        return dials.filter((d) => d.closed).length
      },
      async evidence() {
        await status()
        for (const marker of [
          'relay',
          '/ws-proxy/management',
          '/ws-proxy/signal',
        ])
          assert(lines.filter((line) => line === marker).length >= 2, marker)
        for (const marker of [
          'registered 1',
          'registered 2',
          'sync 1',
          'sync 2',
        ])
          assert(lines.includes(marker))
        assert.equal(dials.length, 3)
        assert(dials.every((d) => d.sent > 0 && d.closed))
        assert(dials[0]!.received >= payload)
        const interruptedWireBytes = dials.slice(1).map((d) => d.received)
        assert(interruptedWireBytes.every((n) => n >= 65536 && n < payload))
        assert.equal(aborted, 2)
        assert(relayBytes - before >= payload)
        assert.equal(subscribers.size, 0)
        assert.deepEqual(errors, [])
        return {
          peers: 2,
          relayConnections: lines.filter((line) => line === 'relay').length,
          relayBytes: relayBytes - before,
          bytes: payload,
          interruptedWireBytes,
        }
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}
