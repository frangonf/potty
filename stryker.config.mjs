// Each group uses only in-process tests against the emitted modules. No
// shell, network, browser or session manager is started for each mutant.
const targets = new Map([
  [
    'wire',
    {
      mutate: ['packages/protocol/src/wire.ts'],
      tests: [
        'protocol.test.mjs',
        'protocol-limits.test.ts',
        'protocol-properties.test.ts',
        'protocol-requests.test.ts',
        'protocol-snapshots.test.ts',
        'protocol-sparse.test.ts',
        'terminal-client.test.mjs',
        'terminal-properties.test.ts',
        'external-inputs.test.ts',
      ],
    },
  ],
  [
    'frames',
    { mutate: ['apps/web/src/frames.ts'], tests: ['frame-properties.test.ts'] },
  ],
  [
    'output',
    {
      mutate: ['packages/sidecar/src/output.ts'],
      tests: ['output-properties.test.ts'],
    },
  ],
  [
    'transcript',
    {
      mutate: ['packages/sidecar/src/transcript.ts'],
      tests: ['transcript-properties.test.ts'],
    },
  ],
  [
    'reduction',
    {
      mutate: [
        'packages/session/src/reduce.ts',
        'packages/session/src/verify.ts',
      ],
      tests: [
        'reduce.test.ts',
        'verify.test.ts',
        'reduction-properties.test.ts',
      ],
    },
  ],
  [
    'bundles',
    {
      mutate: [
        'packages/protocol/src/bundle.ts',
        'packages/protocol/src/files.ts',
        'packages/protocol/src/patch.ts',
      ],
      tests: [
        'bundle-properties.test.ts',
        'reproduction.test.ts',
        'patch.test.ts',
      ],
    },
  ],
])
const name = process.env.POTTY_MUTATION_TARGET ?? 'wire'
const target = targets.get(name)
if (!target)
  throw Error(
    'Expected POTTY_MUTATION_TARGET in ' + [...targets.keys()].join(', '),
  )
const tests = target.tests.map((file) => 'testbench/' + file)

export default {
  mutate: target.mutate,
  ignorePatterns: [
    '**',
    '!package.json',
    '!packaging/emit.mjs',
    '!packaging/portable.mjs',
    '!apps/web/index.html',
    '!apps/web/app.css',
    '!{packages,apps}/*/src/**/*.ts',
    '!testbench/generation.ts',
    '!testbench/stream-chunks.ts',
    '!testbench/canvas.mjs',
    ...tests.map((path) => '!' + path),
  ],
  testRunner: 'command',
  buildCommand: 'node packaging/emit.mjs',
  commandRunner: {
    // Node can silently skip a missing file among multiple test paths.
    command: [
      ...tests.map((path) => 'test -s ' + path),
      'node --test --test-isolation=none ' + tests.join(' '),
    ].join(' && '),
  },
  coverageAnalysis: 'off',
  thresholds: { high: 95, low: 90, break: 90 },
  concurrency: 2,
  tempDirName: 'coverage/stryker-' + name,
  reporters: ['clear-text', 'json'],
  jsonReporter: {
    fileName:
      name === 'wire'
        ? 'coverage/mutation.json'
        : 'coverage/mutation-' + name + '.json',
  },
}
