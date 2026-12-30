import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'
import { childArgs, matrix, settings, profileFlags } from './soak-matrix.ts'

const profiles = ['host', 'guest', 'default', 'bounded', 'off']
const all = ['--profiles', profiles.join(','), '--runs', '2']
const host = '.potty-dev/run-ab12CD/reports/soak.json'
const guest = '.potty-dev/run-ab12CD/reports/guest-soak.json'
const ok = (path: string) => ({ code: 0, stdout: path + '\n' })

test('a detached soak stops on coordinator loss without holding a finished job open', async () => {
  for (const active of [false, true]) {
    const link = new URL('./soak-jobs.ts', import.meta.url)
    const probe = `
      import { watchCoordinator } from ${JSON.stringify(link.href)}
      watchCoordinator(2)
      if (${active}) {
        setTimeout(() => process.exit(2), 3000)
        process.send('ready')
      }
    `
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', probe],
      {
        detached: true,
        env: {},
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      },
    )
    let disconnected = false
    child.once('message', (message) => {
      if (message === 'ready') {
        disconnected = true
        child.disconnect()
      }
    })
    const timeout = setTimeout(() => child.kill('SIGKILL'), 8000)
    const [code, signal] = await once(child, 'exit').finally(() =>
      clearTimeout(timeout),
    )
    assert.equal(disconnected, active)
    assert.equal(code, active ? null : 0)
    assert.equal(signal, active ? 'SIGTERM' : null)
  }
})

test('matrix limits the number and duration of child soaks before launch', () => {
  assert.deepEqual(settings([]), {
    seconds: 60,
    cycles: 3,
    runs: 1,
    jobs: 2,
    profiles: ['host', 'guest'],
  })
  assert.equal(settings(['--profiles=guest', '--jobs=10']).jobs, 1)
  assert.equal(settings([...all, '--jobs=10']).jobs, 10)
  assert.deepEqual(settings(['--profiles=all']).profiles, profiles)
  assert.throws(() => settings(['--profiles=guest,all']))
  for (const bad of [
    '--seconds=1',
    '--seconds=3601',
    '--cycles=0',
    '--cycles=11',
    '--jobs=0',
    '--jobs=1.5',
    '--jobs=11',
    '--runs=0',
    '--runs=3',
    '--runs=Infinity',
    '--profiles=',
    '--profiles=host,',
    '--profiles=off,off',
    '--profiles=guest,unknown',
    '--devtools=off',
    '--project=/',
    'custom.ts',
  ])
    assert.throws(() => settings([bad]), bad)
})

test('a report must match the requested profile, duration, fixture and job count', () => {
  const plan = settings(['--seconds=2', '--cycles=1'])
  const id = 'run-Xx01aB'
  const metadata = {
    seconds: 2,
    cycles: 1,
    parallelJobs: 2,
    parallelRunId: id,
    node: 'v26.15.1',
    chromium: '161.0',
    revision: 'a'.repeat(40),
    platform: 'linux',
    arch: 'x64',
    clean: true,
    startedAtMs: 10000000,
    elapsedMs: 8000,
    keys: 16,
    resizeEvery: 2,
    resizes: 8,
  }
  const sample = {
    runner: 200000,
    manager: 93000,
    browser: 403000,
    interactiveWorker: 60000,
    outputWorker: 70000,
  }
  const phases = ['warmup', 'control', 'output', 'recovery'].map((kind, i) => ({
    kind,
    cycle: Math.floor(i / 2),
    startMs: 2000 * i,
    endMs: 2000 * (i + 1),
    resizes: 2,
    latencyMs: {
      count: 4,
      p50: 20,
      p95: 25,
      max: 40,
      first120p95: 25,
      last120p95: 25,
    },
    outputSnapshots: kind === 'output' ? 60 : 0,
    ...(kind === 'output' ? { maxOutputGapMs: 333 } : {}),
    samples: [0, 2000].map((offset) => ({
      atMs: 2000 * i + offset,
      rssKiB: sample,
      load1: 0.1,
    })),
  }))
  const result = { ...metadata, phases }
  const run = (data: object) =>
    profileFlags(plan, 'host', id, JSON.stringify({ ...result, ...data }))
  assert.equal(run({}), undefined)
  const diagnostics = {
    ...result,
    devtools: 'off',
    responses: { send: 40, next: 20, list: 3, encodedBytes: 20000 },
  }
  assert.equal(
    profileFlags(plan, 'off', id, JSON.stringify(diagnostics)),
    undefined,
  )
  assert.throws(() =>
    profileFlags(plan, 'bounded', id, JSON.stringify(diagnostics)),
  )
  for (const change of [
    { seconds: 600 },
    { cycles: 3 },
    { parallelJobs: 3 },
    { parallelRunId: 'run-xxxxxx' },
    { interrupted: 'opening' },
    { devtools: 'off' },
    { workload: 'guest' },
    { keys: 0 },
    { phases: [] },
    { phases: phases.slice(1) },
    { elapsedMs: 1 },
    { resizes: 7 },
  ])
    assert.throws(() => run(change))
  for (const change of [
    { latencyMs: {} },
    { samples: [] },
    { maxOutputGapMs: undefined },
    { maxOutputGapMs: 10001 },
    { outputSnapshots: 0 },
  ]) {
    assert.throws(() =>
      run({
        phases: phases.map((p) =>
          p.kind === 'output' ? { ...p, ...change } : p,
        ),
      }),
    )
  }
  // Supplying only the worker count and a precomputed summary is insufficient.
  const guest = {
    ...result,
    workload: 'guest',
    disposed: true,
    workers: 1,
    errors: 0,
    diagnostic: { investigate: [] },
  }
  assert.throws(() => profileFlags(plan, 'guest', id, JSON.stringify(guest)))
  assert.throws(() =>
    profileFlags(
      plan,
      'guest',
      id,
      JSON.stringify({ ...guest, phases: undefined }),
    ),
  )
})

test('children run only the selected entry point with explicit phase settings', () => {
  const options = settings(['--seconds=3600', '--cycles=10'])
  const args = ['--seconds', '3600', '--cycles', '10']
  assert.deepEqual(childArgs(options, 'host'), ['testbench/soak.ts', ...args])
  assert.deepEqual(childArgs(options, 'guest'), [
    'testbench/guest-soak.ts',
    ...args,
  ])
  for (const mode of ['default', 'bounded', 'off'] as const)
    assert.deepEqual(childArgs(options, mode), [
      'testbench/soak.ts',
      ...args,
      '--devtools',
      mode,
    ])
})

test('a bounded queue reverses the repeat and preserves plan order despite failures', async () => {
  const options = settings([...all, '--jobs=3'])
  const started: string[] = []
  const first = Promise.withResolvers<void>()
  let active = 0
  let peak = 0
  const summary = await matrix(options, {
    isReport: () => true,
    async launch({ profile, run }) {
      started.push(profile + run)
      peak = Math.max(peak, ++active)
      try {
        if (started.length === 1) await first.promise
        else if (started.length === 2) {
          await Promise.resolve()
          throw Error('private child details')
        } else first.resolve()
        await Promise.resolve()
        const id = 'run-' + profile.slice(0, 3) + '00' + run
        const file = profile === 'guest' ? 'guest-soak.json' : 'soak.json'
        return {
          code: profile === 'off' && run === 2 ? 1 : 0,
          stdout: '.potty-dev/' + id + '/reports/' + file + '\n',
        }
      } finally {
        active--
      }
    },
  })
  assert.equal(peak, 3)
  assert.deepEqual(started, [
    ...profiles.map((p) => p + 1),
    ...profiles.toReversed().map((p) => p + 2),
  ])
  assert.deepEqual(
    summary.results.map(({ profile, run }) => profile + run),
    started,
  )
  assert.deepEqual(
    summary.results.filter((r) => r.status !== 'completed'),
    [
      { profile: 'guest', run: 1, status: 'failed', report: null },
      { profile: 'off', run: 2, status: 'failed', report: null },
    ],
  )
  assert.equal(summary.jobs, 3)
  assert.doesNotMatch(JSON.stringify(summary), /private/)
})

test('only one fresh, matching report per fixture counts as a completion', async () => {
  const options = settings(['--profiles=host'])
  for (const stdout of [
    '',
    guest + '\n',
    host + '\nprivate screen\n',
    host + '\n' + host + '\n',
    '/' + host + '\n',
    host.replace('ab12CD', '../../') + '\n',
    host.replace('soak.', 'soak-partial-copy.') + '\n',
    host.replace('ab12CD', 'absent') + '\n',
  ]) {
    const { results } = await matrix(options, {
      launch: async () => ({ code: 0, stdout }),
      isReport: (path) => !path.includes('absent'),
    })
    assert.deepEqual(results, [
      { profile: 'host', run: 1, status: 'failed', report: null },
    ])
  }
  const { results } = await matrix(settings([]), {
    launch: async ({ profile }) => ok(profile === 'host' ? host : guest),
    isReport: () => true,
  })
  assert(results.every((r) => r.status === 'failed' && !r.report))
})

test('failed children retain only matching, fresh partial report paths', async () => {
  for (const [profile, path] of [
    ['host', host],
    ['guest', guest],
  ] as const) {
    const partial = path.replace('soak.json', 'soak-partial.json')
    for (const code of [1, 0]) {
      const { results } = await matrix(settings(['--profiles=' + profile]), {
        launch: async () => ({ code, stdout: partial + '\n' }),
        isReport: () => true,
      })
      assert.deepEqual(results, [
        { profile, run: 1, status: 'failed', report: partial },
      ])
    }
    const { results } = await matrix(settings(['--profiles=' + profile]), {
      launch: async () => ({
        code: 1,
        stdout: partial + '\nprivate content\n',
      }),
      isReport: () => true,
    })
    assert.deepEqual(results, [
      { profile, run: 1, status: 'failed', report: null },
    ])
  }
})

test('one timeout leaves the next child independent and ignores late success', async () => {
  const options = settings(['--seconds=2', '--cycles=1', '--jobs=1'])
  let count = 0
  const stopped: boolean[] = []
  const timeout = new AbortController()
  const { results } = await matrix(options, {
    deadline(ms) {
      assert(ms > 8000 && ms < 300000)
      return ++count === 1 ? timeout.signal : new AbortController().signal
    },
    async launch({ profile }, signal) {
      if (profile === 'host') timeout.abort()
      stopped.push(signal.aborted)
      return ok(profile === 'host' ? host : guest)
    },
    isReport: () => true,
  })
  assert.deepEqual(stopped, [true, false])
  assert.deepEqual(results, [
    { profile: 'host', run: 1, status: 'timed-out', report: null },
    { profile: 'guest', run: 1, status: 'completed', report: guest },
  ])
})

test('a timed-out lane retains only its own unique partial report', async () => {
  const partial = host.replace('soak.json', 'soak-partial.json')
  for (const shared of [false, true]) {
    const timeout = new AbortController()
    const next = shared ? guest : guest.replace('ab12CD', 'cd34EF')
    const { results } = await matrix(settings(['--jobs=1']), {
      deadline: () =>
        timeout.signal.aborted ? new AbortController().signal : timeout.signal,
      async launch({ profile }) {
        if (profile === 'guest') return ok(next)
        timeout.abort()
        return { code: null, stdout: partial + '\n' }
      },
      isReport: () => true,
    })
    assert.deepEqual(results, [
      {
        profile: 'host',
        run: 1,
        status: 'timed-out',
        report: shared ? null : partial,
      },
      {
        profile: 'guest',
        run: 1,
        status: shared ? 'failed' : 'completed',
        report: shared ? null : next,
      },
    ])
  }
})

test('cancellation keeps matching partial evidence and rejects stale, private and late success paths', async () => {
  const controller = new AbortController()
  const partial = host.replace('soak.json', 'soak-partial.json')
  const evidence = guest.replace('soak.json', 'soak-partial.json')
  const { results } = await matrix(settings([...all, '--jobs=5']), {
    signal: controller.signal,
    async launch({ profile }) {
      if (profile === 'off') controller.abort()
      await Promise.resolve()
      switch (profile) {
        case 'host':
          return ok(host)
        case 'guest':
          return { code: 1, stdout: evidence + '\n' }
        case 'default':
          return ok(evidence)
        case 'bounded':
          return ok(partial + '\nprivate content')
        case 'off':
          return ok(partial.replace('ab12CD', 'absent'))
      }
    },
    isReport: (path) => !path.includes('absent'),
  })
  assert(results.every((r) => r.status === 'cancelled'))
  assert.deepEqual(
    results.filter((r) => r.report),
    [{ profile: 'guest', run: 1, status: 'cancelled', report: evidence }],
  )
})

test('interrupting the matrix stops active children and never launches queued ones', async () => {
  const controller = new AbortController()
  const started: string[] = []
  const stopped: boolean[] = []
  const { results } = await matrix(settings(all), {
    signal: controller.signal,
    async launch({ profile }, signal) {
      started.push(profile)
      if (started.length === 2) controller.abort()
      await Promise.resolve()
      stopped.push(signal.aborted)
      return ok(host)
    },
    isReport: () => true,
  })
  assert.deepEqual(started, ['host', 'guest'])
  assert.deepEqual(stopped, [true, true])
  assert.equal(results.length, 10)
  assert(results.every((r) => r.status === 'cancelled' && !r.report))
})
