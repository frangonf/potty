import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  statSync,
  copyFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { parseBundle } from '../packages/protocol/src/bundle.ts'

test(
  'the CI exporter runs only in the pinned guest, keeps the oracle out, and refuses links and replacement',
  { timeout: 60000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'potty-case-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const call = (directory: string, name: string) =>
      spawnSync(
        process.execPath,
        [
          resolve('apps/cli/src/case.ts'),
          'capture',
          directory,
          join(root, name),
        ],
        {
          encoding: 'utf8',
          timeout: 20000,
          env: { HOME: root, PATH: '/usr/bin:/bin', TMPDIR: root },
        },
      )
    const fixture = resolve('testbench/fixtures/filter')
    const failed = call(fixture, 'failed.json')
    assert.equal(failed.status, 1, failed.stderr)
    assert.match(failed.stdout, /failed/)
    const out = join(root, 'failed.json')
    const baseline = readFileSync(out, 'utf8')
    const saved = await parseBundle(baseline)
    assert.equal(saved.recipe, 'filter')
    assert.equal(saved.exitCode, 0)
    assert.equal(statSync(out).mode & 0o077, 0)
    const proposed = join(root, 'proposal.json')
    const { createPatch } = await import('../packages/protocol/src/patch.ts')
    writeFileSync(proposed, createPatch(saved, `awk '{print $2}' "$1"\n`))
    const check = (...args: string[]) =>
      spawnSync(process.execPath, [resolve('apps/cli/src/case.ts'), ...args], {
        env: { HOME: root, PATH: '/usr/bin:/bin', TMPDIR: root },
        encoding: 'utf8',
        timeout: 20000,
      })
    const before = check('inspect', out, proposed)
    assert.equal(before.status, 0, before.stderr)
    const { approval } = JSON.parse(before.stdout)
    assert.match(approval, /^[a-f0-9]{64}$/)
    const after = check('verify', out, proposed, '--approve', approval)
    assert.equal(after.status, 0, after.stderr)
    const evidence = JSON.parse(after.stdout)
    assert.equal(evidence.base, saved.id)
    assert.equal(evidence.patchSha256, approval)
    assert.equal(evidence.passed, true)
    writeFileSync(proposed, createPatch(saved, 'echo forged\n'))
    assert.equal(
      check('verify', out, proposed, '--approve', approval).status,
      2,
    )
    for (const name of ['input.txt', 'expected.txt'])
      copyFileSync(join(fixture, name), join(root, name))
    const script = join(root, 'filter.sh')
    symlinkSync(join(fixture, 'filter.sh'), script)
    assert.equal(call(root, 'link.json').status, 2)
    rmSync(script)
    writeFileSync(
      script,
      `test ! -e /work/expected.txt || exit 3
test ! -e /work/extra || exit 4
awk '{print $2}' "$1"
`,
    )
    writeFileSync(join(root, 'extra'), 'private')
    const pass = call(root, 'pass.json')
    assert.equal(pass.status, 0, pass.stderr)
    assert.match(pass.stdout, /passed/)
    // A symlink before .. must not be collapsed to a different script.
    mkdirSync(join(root, 'other', 'nested'), { recursive: true })
    symlinkSync(join(root, 'other', 'nested'), join(root, 'link'))
    // An empty directory resolves at the kernel level. Lexical resolution
    // would instead run the passing script in root.
    assert.equal(call(root + '/link/..', 'unexpected.json').status, 2)
    assert.equal(call(root, 'failed.json').status, 2)
    assert.equal(readFileSync(out, 'utf8'), baseline)
  },
)
