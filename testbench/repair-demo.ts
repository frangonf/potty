import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../apps/cli/src/case.ts', import.meta.url))
const fixture = fileURLToPath(new URL('./fixtures/filter', import.meta.url))

function command(root: string, exit: number, ...args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    env: { HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(result.status, exit, result.stderr)
  return JSON.parse(result.stdout)
}

export async function captureFailure() {
  const dir = await mkdtemp(join(tmpdir(), 'potty-ci-'))
  try {
    const result = command(dir, 1, 'capture', fixture, 'failure.json')
    assert.equal(result.check, 'failed')
    assert.equal(result.exitCode, 0)
    return await readFile(join(dir, 'failure.json'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function verifyComparisonDownload(
  original: string,
  change: string,
) {
  const dir = await mkdtemp(join(tmpdir(), 'potty-agent-review-'))
  try {
    const inputs = ['potty-bundle.json', 'verified-change.json']
    await writeFile(join(dir, inputs[0]!), original)
    await writeFile(join(dir, inputs[1]!), change)
    const preview = command(dir, 0, 'inspect', ...inputs)
    assert.equal(preview.files['expected.txt'], 'expected\n')
    assert.equal(preview.files['actual.txt'], 'actual\n')
    assert.equal(preview.replacement, 'expected\n')
    const result = command(
      dir,
      0,
      'verify',
      ...inputs,
      '--approve',
      preview.approval,
    )
    assert.equal(result.base, JSON.parse(original).id)
    assert.equal(result.patchSha256, preview.approval)
    assert.equal(result.baselineExitCode, 1)
    assert.equal(result.exitCode, 0)
    assert.equal(result.passed, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function verifyRepair(
  original: Buffer,
  patch: Buffer,
  proof: unknown,
  reduced: Buffer,
  reproductionMs: number,
) {
  const dir = await mkdtemp(join(tmpdir(), 'potty-review-'))
  try {
    await writeFile(join(dir, 'failure.json'), original)
    await writeFile(join(dir, 'patch.json'), patch)
    const inputs = ['failure.json', 'patch.json']
    const preview = command(dir, 0, 'inspect', ...inputs)
    assert.equal(preview.proposedScript, `awk '{print $2}' "$1"\n`)
    const independent = command(
      dir,
      0,
      'verify',
      ...inputs,
      '--approve',
      preview.approval,
    )
    assert.equal(independent.passed, true)
    assert.deepEqual(independent, proof)
    console.log(
      'Reproduced CI failure in Chromium and independently verified the browser patch in Node',
      { reproductionMs, bytes: original.length, reducedBytes: reduced.length },
    )
    // Opt in only for this known synthetic case. Never upload the test directory.
    if (process.env.POTTY_REPAIR_DEMO === '1') {
      const out = fileURLToPath(
        new URL('../dist/repair-demo/', import.meta.url),
      )
      await mkdir(out, { mode: 0o700 })
      for (const [name, bytes] of Object.entries({
        'failure.json': original,
        'patch.json': patch,
        'evidence.json': JSON.stringify(proof),
        'reduced.json': reduced,
      })) {
        await writeFile(join(out, name), bytes, { flag: 'wx', mode: 0o600 })
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
