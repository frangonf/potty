import { fileURLToPath } from 'node:url'
import { createFixture } from './fixture.mjs'
import { runBench } from './run.mjs'

try {
  if (
    process.argv.length !== 3 ||
    !['prepare', 'run'].includes(process.argv[2])
  ) {
    throw new Error(
      'Usage: node testbench/cli.mjs prepare|run (no target paths or executables)',
    )
  }
  const root = fileURLToPath(new URL('..', import.meta.url))
  const result =
    process.argv[2] === 'prepare'
      ? { status: 'prepared', ...createFixture(root) }
      : runBench(root)
  const { output, ...report } = result
  if (output) console.error(output.trimEnd())
  console.log(JSON.stringify(report, null, 2))
  process.exitCode = result.status === 'failed' ? 1 : 0
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
