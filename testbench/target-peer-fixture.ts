import { syncBuiltinESMExports } from 'node:module'
import processApi, { type SpawnSyncOptions } from 'node:child_process'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
if (process.env.NO_SORT) {
  const access = fs.accessSync
  fs.accessSync = (path, mode) => {
    if (path === '/usr/bin/sort') throw Error('missing tool')
    return access(path, mode)
  }
}
const spawn = processApi.spawnSync
// Intercept just the two synchronous calls used by this CLI. No SSH process
// is started, including when a test supplies an unexpected destination.
function intercept(exe: string, args: string[], opts: SpawnSyncOptions) {
  if (process.env.NO_LAUNCH)
    throw Error('Unexpected process launch in offline comparison')
  if (exe === '/usr/bin/sort') {
    fs.appendFileSync(
      'starts',
      process.env.XDG_STATE_HOME?.endsWith('/peer') ? 'peer\n' : 'local\n',
    )
    return spawn(exe, args, opts)
  }
  assert.equal(exe, '/usr/bin/ssh')
  assert.deepEqual(args.slice(-3), [
    '--',
    'guest@example.invalid',
    'potty target peer',
  ])
  for (const flag of [
    '-a',
    '-T',
    '-oBatchMode=yes',
    '-oStrictHostKeyChecking=yes',
    '-oClearAllForwardings=yes',
  ])
    assert.ok(args.includes(flag))
  const request = JSON.parse(String(opts.input))
  if (request.action === 'probe')
    assert.deepEqual(request, { version: 1, action: 'probe' })
  const result = spawn(
    process.execPath,
    ['--import', import.meta.url, process.argv[1]!, 'target', 'peer'],
    {
      ...opts,
      env: { ...process.env, XDG_STATE_HOME: join(process.cwd(), 'peer') },
    },
  )
  if (request.action === 'probe' && process.env.WRONG_BUILD) {
    result.stdout = JSON.stringify({
      ...JSON.parse(String(result.stdout)),
      guest: '0'.repeat(64),
    })
  }
  if (request.action === 'run' && process.env.LOSE_REPLY) return { status: 255 }
  return result
}
Object.assign(processApi, { spawnSync: intercept })
syncBuiltinESMExports()
