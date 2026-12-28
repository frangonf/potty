// Exercise a trusted extracted package or a local Nix derivation. No install.
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
if (process.argv.length !== 3)
  throw new Error('Expected the trusted installation root')
const bin = realpathSync(resolve(process.argv[2], 'bin/potty'))
const base = realpathSync(mkdtempSync('/tmp/ps-')),
  cwd = join(base, 'demo project')
mkdirSync(cwd)
const env = {
  HOME: base,
  XDG_STATE_HOME: join(base, 'state'),
  PATH: '/usr/bin:/bin',
  LANG: 'C.UTF-8',
  TMPDIR: base,
}
const server = spawn(bin, ['serve', '--clean'], {
  cwd,
  env,
  stdio: ['ignore', 'pipe', 'inherit'],
})
const done = once(server, 'close')
function cli(...args) {
  const result = spawnSync(bin, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 10000,
  })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}
try {
  const [message] = await Promise.race([
    once(server.stdout, 'data'),
    done,
    delay(12000, [], { ref: false }),
  ])
  assert.match(String(message), /Serving/)
  assert.match(cli('target', '--help'), /potty target inspect/)
  const id = cli('new', '--name', 'standalone')
  assert.equal(JSON.parse(cli('list', '--json'))[0].id, id)
  const job = cli('run', '--name', 'check', '--', '/bin/echo', 'test')
  cli('wait', job)
  assert.equal(JSON.parse(cli('jobs', '--json'))[0].exitCode, 0)
  cli('stop', '--yes')
  assert.equal((await done)[0], 0)
  console.log('Relocated standalone smoke passed', cli('--version'))
} finally {
  server.kill()
  await done
  rmSync(base, { recursive: true, force: true })
}
