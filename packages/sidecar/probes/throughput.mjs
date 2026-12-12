import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from 'node:worker_threads'
import { once } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import wire from '../../protocol/wire.cjs'

export function stats(samples) {
  assert.ok(samples.length)
  const sorted = samples.toSorted((a, b) => a - b)
  const rank = (p) => sorted[Math.ceil(p * sorted.length) - 1]
  return {
    count: samples.length,
    p50: rank(0.5),
    p95: rank(0.95),
    max: sorted.at(-1),
  }
}

async function prepare(engine) {
  const { createTerminal } =
    engine === 'native'
      ? await import('@coder/libghostty-vt-node')
      : await (await import('./wasm.mjs')).loadWasm(process.env.POTTY_VT_WASM)
  const term = createTerminal({ cols: 100, rows: 30, scrollbackLimit: 0 })
  const chunk = Buffer.from(
    ('\x1b[1;32mPotty café 界\x1b[0m ' + 'x'.repeat(65) + '\r\n').repeat(512),
  )
  function batch(i) {
    term.feed(chunk)
    term.feed(Buffer.from('END_' + i + '\r\n'))
    const frame = term.snapshot({ includeCells: true })
    wire.validateSnapshot(frame)
    assert.ok(frame.visibleLines.some((l) => l.text.trim() === 'END_' + i))
    return Buffer.byteLength(JSON.stringify(frame))
  }
  for (let i = 0; i < 5; i++) batch(i)
  return async (count) => {
    let bytes = 0,
      frameBytes = 0
    try {
      for (let i = 0; i < count; i++) {
        frameBytes = Math.max(frameBytes, batch(i))
        bytes += chunk.length + Buffer.byteLength('END_' + i + '\r\n')
        await setImmediate()
      }
      return { bytes, frameBytes }
    } finally {
      term.dispose()
    }
  }
}

export async function measure(engine, placement, count = 160) {
  const thread =
    placement === 'thread'
      ? new Worker(new URL(import.meta.url), { workerData: engine })
      : null
  let heartbeat
  try {
    let run
    if (thread) {
      await once(thread, 'message')
      run = async (n) => {
        thread.postMessage(n)
        return (await once(thread, 'message'))[0]
      }
    } else run = await prepare(engine)
    const start = performance.now(),
      cpu = process.cpuUsage()
    let previous = start,
      maxGapMs = 0
    function tick() {
      const now = performance.now()
      maxGapMs = Math.max(maxGapMs, now - previous)
      previous = now
    }
    heartbeat = setInterval(tick, 2)
    const result = await run(count)
    tick()
    const elapsedMs = performance.now() - start
    const { user, system } = process.cpuUsage(cpu)
    return {
      engine,
      placement,
      ...result,
      elapsedMs,
      cpuMs: (user + system) / 1000,
      peakRssKiB: process.resourceUsage().maxRSS,
      maxGapMs,
      mibPerSecond: (result.bytes * 1000) / (1024 ** 2 * elapsedMs),
    }
  } finally {
    clearInterval(heartbeat)
    await thread?.terminate()
  }
}

if (!isMainThread) {
  const run = await prepare(workerData)
  parentPort.postMessage('ready')
  const [count] = await once(parentPort, 'message')
  parentPort.postMessage(await run(count))
} else if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  console.log(JSON.stringify(await measure(process.argv[2], process.argv[3])))
}
