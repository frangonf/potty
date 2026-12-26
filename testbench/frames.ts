// One generated screen at a time, with no keyboard, manager or PTY delay.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { packageSdk } from '../packaging/sdk.mjs'
import { stats } from '../packages/sidecar/probes/throughput.mjs'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'
import type { CreateTerminal } from '../packages/sidecar/src/types.ts'
import type { Snapshot } from '../packages/protocol/src/index.ts'
import type { Screen } from '../packages/client-core/src/index.ts'

const create: CreateTerminal = (await loadWasm()).createTerminal
const grid = { cols: 100, rows: 30 }
const warmup = 4
const count = 32
function workload(redraw: boolean) {
  const term = create({ ...grid, scrollbackLimit: 0 })
  const frames = []
  try {
    for (let i = 0; i < count + warmup; i++) {
      const rows = Array.from(
        { length: grid.rows },
        (_, row) =>
          '\x1b[' +
          (row + 1) +
          ';1H\x1b[32m' +
          String(i).padStart(3, '0') +
          '\x1b[0m ' +
          String.fromCharCode(65 + (i % 26)).repeat(84),
      )
      const data = Buffer.from(i && !redraw ? rows.at(-1)! : rows.join(''))
      const start = performance.now()
      term.feed(data)
      const snapshot = term.snapshot()
      const encoded = performance.now()
      const body = JSON.stringify([
        { type: 'snapshot', sessionId: 'synthetic', sequence: i + 1, snapshot },
      ])
      const end = performance.now()
      frames.push({
        body,
        engine: encoded - start,
        encode: end - encoded,
        bytes: Buffer.byteLength(body),
      })
    }
  } finally {
    term.dispose()
  }
  return frames
}

const temp = mkdtempSync('/tmp/potty-frames-')
let browser
let frames: ReturnType<typeof workload> = []
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  if (req.url === '/')
    return res.end(
      '<!doctype html><main style="width:960px;height:680px"></main>',
    )
  if (req.url === '/core.mjs') {
    res.setHeader('Content-Type', 'text/javascript')
    return res.end(readFileSync(join(temp, 'sdk/core.mjs')))
  }
  const index = /^\/frame\/(\d+)$/.exec(req.url ?? '')?.[1]
  const frame = index && frames[Number(index)]
  if (!frame) return res.writeHead(404).end()
  res.setHeader('Content-Type', 'application/json')
  res.end(frame.body)
})
try {
  packageSdk(join(temp, 'sdk'))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: temp, TMPDIR: temp, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: ['--no-proxy-server'],
  })
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:' + address.port)
  for (const redraw of [false, true]) {
    frames = workload(redraw)
    const samples = await page.evaluate(async (n) => {
      const modulePath = '/core.mjs'
      const { mountTerminal } = await import(modulePath)
      const screen: Screen = mountTerminal(
        document.querySelector('main'),
        () => false,
        { replay: true },
      )
      const samples = []
      for (let i = 0; i < n; i++) {
        const start = performance.now()
        const text = await (await fetch('/frame/' + i)).text()
        const received = performance.now()
        const frame: Snapshot = JSON.parse(text)[0].snapshot
        const parsed = performance.now()
        screen.render(frame)
        const rendered = performance.now()
        await new Promise(requestAnimationFrame)
        const end = performance.now()
        if (
          !document
            .querySelector('pre')
            ?.textContent?.includes(String(i).padStart(3, '0'))
        )
          throw Error('Stale screen')
        samples.push({
          transfer: received - start,
          decode: parsed - received,
          render: rendered - parsed,
          animation: end - rendered,
        })
      }
      screen.dispose()
      return samples
    }, frames.length)
    const measured = frames.slice(warmup)
    const timings = samples.slice(warmup)
    console.log(
      JSON.stringify({
        workload: redraw ? 'redraw' : 'single-row',
        grid,
        chromium: browser.version(),
        bytes: stats(measured.map((f) => f.bytes)),
        ms: {
          engine: stats(measured.map((f) => f.engine)),
          encode: stats(measured.map((f) => f.encode)),
          transfer: stats(timings.map((f) => f.transfer)),
          decode: stats(timings.map((f) => f.decode)),
          render: stats(timings.map((f) => f.render)),
          animation: stats(timings.map((f) => f.animation)),
        },
      }),
    )
  }
} finally {
  await browser?.close()
  server.close()
  server.closeAllConnections()
  rmSync(temp, { recursive: true, force: true })
}
