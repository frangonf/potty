// Isolated preview application and an in-memory parent. No host listener.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const shim = await build({
  entryPoints: ['packages/session/src/review-ws-shim.ts'],
  bundle: true,
  format: 'iife',
  write: false,
})
const home = mkdtempSync(join(tmpdir(), 'potty-ws-'))
let browser
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: ['--no-proxy-server', '--disable-background-networking'],
  })
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('websocket', () => errors.push('Native socket opened'))
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    const body =
      url.pathname === '/'
        ? '<iframe src="/preview"></iframe>'
        : url.pathname === '/preview'
          ? '<script src="/shim.js"></script>'
          : shim.outputFiles[0]!.text
    return route.fulfill({
      body,
      contentType:
        url.pathname === '/shim.js' ? 'text/javascript' : 'text/html',
    })
  })
  await page.goto('http://127.0.0.1/')
  await page.evaluate(() => {
    addEventListener('message', ({ data, ports, source, origin }) => {
      if (
        source !== document.querySelector('iframe')!.contentWindow ||
        origin !== location.origin ||
        data.type !== 'potty-websocket'
      )
        throw Error('Wrong receiver')
      const channel = ports[0]!
      if (data.path === '/deny') {
        channel.postMessage({ type: 'error' })
        channel.close()
        return
      }
      if (data.path === '/blocked') {
        channel.postMessage({ type: 'open', protocol: '' })
        return
      }
      if (data.path !== '/echo?x=1' || data.protocols[0] !== 'echo')
        throw Error('Incorrect path or protocol')
      channel.onmessage = ({ data }) => {
        if (data.type === 'data') {
          channel.postMessage({ type: 'ack' })
          channel.postMessage(data)
        }
        if (data.type === 'close') {
          channel.postMessage({ ...data, wasClean: true })
          channel.close()
        }
      }
      channel.postMessage({ type: 'open', protocol: 'echo' })
    })
  })
  const frame = page.frames()[1]!
  const result = await frame.evaluate(async () => {
    const blocked: string[] = []
    for (const url of [
      'ws://localhost:5173',
      'ws://another.invalid',
      'ws://127.0.0.1:8000',
      'ws://user@127.0.0.1/',
      '/a#b',
    ]) {
      try {
        new WebSocket(url)
      } catch {
        blocked.push(url)
      }
    }
    const denied = new WebSocket('/deny')
    let failed = false
    denied.onerror = () => {
      failed = true
    }
    const denial = await new Promise<number>(
      (resolve) => (denied.onclose = (e) => resolve(e.code)),
    )
    const full = new WebSocket('/blocked')
    const overflow = await new Promise<number>((resolve) => {
      full.onclose = (e) => resolve(e.code)
      full.onopen = () => {
        for (let i = 0; i < 65; i++) full.send('')
      }
    })
    const ws = new WebSocket('/echo?x=1', 'echo')
    const messages: unknown[] = []
    let buffered = 0
    await new Promise<void>((resolve, reject) => {
      ws.onerror = () => reject(Error('Echo refused'))
      ws.onopen = () => {
        ws.send('hello')
        ws.send(new Blob(['a']))
        const view = new Uint8Array([0, 5, 8, 7])
        ws.send(view.subarray(1, 3))
        view.fill(0)
        buffered = ws.bufferedAmount
      }
      ws.addEventListener('message', (event) => {
        if (typeof event.data === 'string') messages.push(event.data)
        else if (event.data instanceof Blob) {
          ws.binaryType = 'arraybuffer'
          messages.push(event.data.text())
        } else {
          messages.push([...new Uint8Array(event.data)])
          ws.close(3001, 'done')
        }
      })
      ws.onclose = (e) => {
        messages.push(e.code, e.reason, e.wasClean)
        resolve()
      }
      setTimeout(() => reject(Error('Echo timed out')), 5000)
    })
    return {
      blocked: blocked.length,
      denial,
      failed,
      overflow,
      messages: await Promise.all(messages),
      buffered,
      remaining: ws.bufferedAmount,
      protocol: ws.protocol,
      closed: ws.readyState === WebSocket.CLOSED,
    }
  })
  assert.deepEqual(result, {
    blocked: 5,
    denial: 1006,
    failed: true,
    overflow: 1006,
    messages: ['hello', 'a', [5, 8], 3001, 'done', true],
    buffered: 8,
    remaining: 0,
    protocol: 'echo',
    closed: true,
  })
  assert.deepEqual(errors, [])
  console.log('Offline Chromium socket shim passed')
} finally {
  await browser?.close()
  rmSync(home, { force: true, recursive: true })
}
