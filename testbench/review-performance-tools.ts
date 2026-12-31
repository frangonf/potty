import assert from 'node:assert/strict'
import { Transform } from 'node:stream'
import { parseArgs } from 'node:util'

export function options(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      runtime: { type: 'string', default: 'node' },
      mbps: { type: 'string', default: '50' },
      'latency-ms': { type: 'string' },
      concurrent: { type: 'boolean', default: false },
      prepared: { type: 'boolean', default: false },
      'soak-seconds': { type: 'string', default: '0' },
      trials: { type: 'string', default: '1' },
    },
  })
  const { runtime, concurrent, prepared } = values
  assert(
    runtime === 'node' || runtime === 'vite' || runtime === 'fastapi',
    'Expected --runtime node, vite or fastapi',
  )
  function integer(raw: string, min: number, max: number, name: string) {
    const value = Number(raw)
    assert(
      /^\d+$/.test(raw) && value >= min && value <= max,
      'Expected ' + name + ' from ' + min + ' to ' + max,
    )
    return value
  }
  assert(
    ['0', '10', '50', '100'].includes(values.mbps),
    'Expected --mbps 0, 10, 50 or 100',
  )
  const mbps = Number(values.mbps)
  return {
    runtime,
    mbps,
    latencyMs: integer(
      values['latency-ms'] ?? (mbps ? '20' : '0'),
      0,
      500,
      '--latency-ms',
    ),
    concurrent,
    prepared,
    soakSeconds: integer(values['soak-seconds'], 0, 3600, '--soak-seconds'),
    trials: integer(values.trials, 1, 7, '--trials'),
  }
}

export const round = (n: number) => Math.round(n * 100) / 100
export function summarize(data: number[]) {
  assert(data.length && data.every((x) => Number.isFinite(x) && x >= 0))
  const sorted = data.toSorted((a, b) => a - b)
  const n = sorted.length
  return {
    samples: n,
    median: round(
      (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.floor(n / 2)]!) / 2,
    ),
    p95: round(sorted[Math.ceil(0.95 * n) - 1]!),
    max: round(sorted[n - 1]!),
  }
}

export function delivery(mbps: number) {
  let next = 0
  return (now: number, bytes: number) => {
    if (!mbps) return now
    next = Math.max(now, next) + (bytes * 8) / (mbps * 1000)
    return next
  }
}

type Bytes = {
  total: number
  artifact: number
  kernel: number
  range: number
  pack: number
  other: number
}

export function phaseBytes(from: Bytes, to: Bytes): Bytes {
  const result = { ...to }
  for (const key of Object.keys(result) as (keyof Bytes)[])
    result[key] -= from[key]
  return result
}

// The review server invokes this once per streamed response. Delay each
// response independently before it joins the shared output queue. Count
// payloads only as they are released from the transform.
export function traffic({
  mbps,
  latencyMs,
}: {
  mbps: number
  latencyMs: number
}) {
  const reserve = delivery(mbps)
  const bytes: Bytes = {
    total: 0,
    artifact: 0,
    kernel: 0,
    range: 0,
    pack: 0,
    other: 0,
  }
  function shape(path: string) {
    const type = path.startsWith('/reviews/')
      ? 'artifact'
      : path.endsWith('/unkernel.wasm')
        ? 'kernel'
        : path.endsWith('.erofs')
          ? 'range'
          : path.endsWith('.pack')
            ? 'pack'
            : 'other'
    let first = true
    let timer: ReturnType<typeof setTimeout> | undefined
    return new Transform({
      transform(chunk: Buffer, _, done) {
        const send = () => {
          if (this.destroyed) return
          bytes[type] += chunk.length
          bytes.total += chunk.length
          done(null, chunk)
        }
        const enqueue = () => {
          const now = performance.now()
          const delay = reserve(now, chunk.length) - now
          if (delay > 0) timer = setTimeout(send, Math.ceil(delay))
          else send()
        }
        const wait = first && latencyMs
        first = false
        if (wait) timer = setTimeout(enqueue, wait)
        else enqueue()
      },
      destroy(error, done) {
        clearTimeout(timer)
        done(error)
      },
    })
  }
  return { shape, snapshot: () => ({ ...bytes }) }
}
