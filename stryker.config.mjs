import { globSync, readFileSync } from 'node:fs'

// Each group uses only in-process tests against the emitted modules. No
// shell, network, browser or session manager is started for each mutant.
const targets = new Map([
  [
    'environment',
    {
      mutate: ['packages/session/src/composition.ts'],
      tests: [
        'review-composition.test.ts',
        'review-composition-plan.test.ts',
        'review-composition-properties.test.ts',
      ],
    },
  ],
  [
    'review',
    {
      mutate: ['packages/protocol/src/screen-diff.ts'],
      tests: ['screen-diff.test.ts', 'comparison-properties.test.ts'],
    },
  ],
  [
    'wire',
    {
      mutate: ['packages/protocol/src/wire.ts'],
      tests: [
        'graphics-wire.test.ts',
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
    {
      mutate: ['apps/web/src/frames.ts'],
      tests: ['frame-properties.test.ts', 'graphics-wire.test.ts'],
    },
  ],
  [
    'pty',
    {
      mutate: ['packages/session/src/pty.ts'],
      tests: [
        'pty-lifecycle.test.ts',
        'pty-policy.test.ts',
        'graphics-schedule.test.ts',
      ],
    },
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
// A feature registers its source and test files together. Keep the same
// per-file gate regardless of which other features share the runner.
for (const path of globSync('testbench/*.mutations.json').sort()) {
  const { group, mutate, tests } = JSON.parse(readFileSync(path, 'utf8'))
  const target = targets.get(group)
  if (
    !target ||
    !Array.isArray(mutate) ||
    !mutate.length ||
    !mutate.every(
      (name) =>
        typeof name === 'string' &&
        /^(?:apps|packages)\/[a-z-]+\/src\/[a-z-]+\.ts$/.test(name),
    ) ||
    !Array.isArray(tests) ||
    !tests.length ||
    !tests.every(
      (name) => typeof name === 'string' && /^[a-z-]+\.test\.ts$/.test(name),
    )
  )
    throw Error('Invalid mutation inputs in ' + path)
  target.mutate.push(...mutate)
  target.tests.push(...tests)
}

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
    '!packages/session/src/node/review.mjs',
    '!apps/web/index.html',
    '!apps/web/app.css',
    '!{packages,apps}/*/src/**/*.ts',
    '!testbench/generation.ts',
    '!testbench/stream-chunks.ts',
    '!testbench/canvas.mjs',
    '!testbench/settled.ts',
    '!testbench/pty-fixture.ts',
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
