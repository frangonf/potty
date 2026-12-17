import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'

const checks = [
  ['Compiler versions', 'check:compilers'],
  ['Formatting', 'format:check'],
  ['Licenses', 'check:licenses'],
  ['TypeScript and protocol contracts', 'typecheck'],
  ['Testbench and sidecar tests', 'test'],
  ['Packed SDK contracts', 'check:sdk'],
  ['Browser workspace', 'check:workspace'],
] as const

const actions = process.env.GITHUB_ACTIONS === 'true'
const summary = actions && process.env.GITHUB_STEP_SUMMARY
if (summary)
  appendFileSync(
    summary,
    '| Check | Result | Seconds |\n| --- | --- | ---: |\n',
  )
for (const [name, script] of checks) {
  const start = performance.now()
  console.log(actions ? '::group::' + name : name)
  const result = spawnSync('pnpm', ['run', script], { stdio: 'inherit' })
  if (actions) console.log('::endgroup::')
  const elapsed = ((performance.now() - start) / 1000).toFixed(1)
  if (summary)
    appendFileSync(
      summary,
      `| ${name} | ${result.status === 0 ? 'Passed' : 'Failed'} | ${elapsed} |\n`,
    )
  if (result.error) throw result.error
  if (result.status !== 0) {
    console.error(
      `${actions ? '::error::' : ''}${name} failed after ${elapsed}s`,
    )
    process.exitCode = result.status ?? 1
    break
  }
}
