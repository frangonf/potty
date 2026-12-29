import assert from 'node:assert/strict'
import { test } from 'node:test'
import { summarizeSoak } from './soak-report.ts'

function fixture() {
  const phases = [
    'warmup',
    'control',
    'output',
    'recovery',
    'output',
    'recovery',
    'output',
    'recovery',
  ].map((kind, i) => {
    const startMs = 600000 * i
    const duration = i ? 600000 : 15000
    return {
      kind,
      cycle: Math.floor(i / 2),
      startMs,
      endMs: startMs + duration,
      latencyMs: { count: 1200, p95: 25, first120p95: 23, last120p95: 27 },
      resizes: 40,
      outputSnapshots: 1200,
      samples: Array.from({ length: duration / 5000 + 1 }, (_, j) => ({
        atMs: startMs + j * 5000,
        rssKiB: {
          runner: 100 * 1024,
          browser: 200 * 1024,
          manager: 80 * 1024,
          interactiveWorker: 50 * 1024,
          outputWorker: 60 * 1024,
        },
      })),
    }
  })
  return {
    revision: 'a'.repeat(40),
    platform: 'linux',
    arch: 'x64',
    node: 'v26.15.1',
    chromium: '161.0',
    seconds: 600,
    cycles: 3,
    keys: 9600,
    resizes: 320,
    elapsedMs: 4800000,
    phases,
    private: 'do not copy',
  }
}

test('recovery medians use the last minute and the larger of 16 MiB or 10%', () => {
  const input = fixture()
  for (const s of input.phases[7]!.samples) {
    s.rssKiB.runner += 16 * 1024
    s.rssKiB.browser += 20 * 1024
    s.rssKiB.manager += 17 * 1024
    if (s.atMs < input.phases[7]!.endMs - 60000) s.rssKiB.runner = 300 * 1024
  }
  input.phases[7]!.samples.at(-1)!.rssKiB.browser = 500 * 1024
  const summary = summarizeSoak(input)
  assert.deepEqual(summary.investigate, ['manager'])
  assert.match(summary.markdown, /browser .*500\.0.*200\.0.*220\.0/)
  assert.match(summary.markdown, /runner .*300\.0.*100\.0.*116\.0/)
  assert.doesNotMatch(summary.markdown, /do not copy/)
  for (const s of input.phases[7]!.samples) s.rssKiB.browser++
  assert.ok(summarizeSoak(input).investigate.includes('browser'))
})

test('latency applies independently to every output phase, strictly below 75 ms', () => {
  const input = fixture()
  input.phases[1]!.latencyMs.p95 = 80
  assert.deepEqual(summarizeSoak(input).investigate, [])
  input.phases[4]!.latencyMs.p95 = 75
  assert.deepEqual(summarizeSoak(input).investigate, ['output 2'])
})

test('short, incomplete and inconsistent reports cannot pass the candidate comparison', () => {
  for (const change of [
    (r: ReturnType<typeof fixture>) => (r.seconds = 60),
    (r: ReturnType<typeof fixture>) => r.phases.pop(),
    (r: ReturnType<typeof fixture>) => r.phases.reverse(),
    (r: ReturnType<typeof fixture>) => r.phases[7]!.samples.splice(-10),
    (r: ReturnType<typeof fixture>) =>
      (r.phases[3]!.samples[0]!.rssKiB.runner = NaN),
    (r: ReturnType<typeof fixture>) => (r.phases[4]!.outputSnapshots = 0),
    (r: ReturnType<typeof fixture>) => r.keys--,
    (r: ReturnType<typeof fixture>) => Object.assign(r, { interrupted: true }),
    (r: ReturnType<typeof fixture>) => (r.revision = '/private/path'),
  ]) {
    const report = fixture()
    change(report)
    assert.throws(() => summarizeSoak(report))
  }
})
