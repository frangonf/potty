import { Script } from 'node:vm'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import {
  readFileSync,
  statSync,
  rmSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import host from '../dist/runtime/packages/sidecar/host.cjs'
import {
  record,
  readRecording,
  htmlReplay,
} from '../dist/runtime/apps/cli/replay.mjs'
import { readHistory } from '../dist/runtime/packages/sidecar/journal.mjs'

test('opt-in observation records complete visible frames across resize and exits cleanly', async (t) => {
  const base = realpathSync(mkdtempSync('/tmp/pr-'))
  const root = join(base, 'root')
  mkdirSync(root)
  const binding = host.projectBinding(root, { stateRoot: join(base, 'state') })
  assert.deepEqual(readHistory(binding.directory), [])
  const manager = host.connectProject(binding, {
    cleanOnly: true,
    journal: true,
  })
  t.after(async () => {
    await manager.close()
    rmSync(base, { recursive: true, force: true })
  })
  let graphic
  const shell = await manager.open((event) => {
    if (event.type === 'snapshot' && event.snapshot.graphics)
      graphic = event.snapshot.graphics.images[0].tiles[0].rgba
  })
  const path = join(base, 'demo.potty')
  const finished = record(manager, shell.id, path)
  for (let i = 0; i < 100 && !(await manager.list())[0]?.observers; i++)
    await delay(20)
  shell.send({
    type: 'input',
    text: "stty -echo; printf '\\033[2J\\033[H\\033_Ga=T,q=2,i=21,s=1,v=1,C=1;/wA%s\\033\\134\\033[8mSEC%s\\033[0mVIS%s\\n' A/w== RET IBLE\r",
  })
  for (
    let i = 0;
    i < 100 && !readFileSync(path, 'utf8').includes('VISIBLE');
    i++
  )
    await delay(20)
  shell.send({ type: 'resize', cols: 96, rows: 30 })
  shell.send({ type: 'input', text: 'exit 3\r' })
  await finished
  assert.equal(graphic, '/wAA/w==')
  const persisted = readFileSync(path, 'utf8')
  assert.ok(!persisted.includes(graphic))
  assert.ok(!persisted.includes('"graphics"'))
  assert.ok(!persisted.includes('SECRET'))
  assert.equal(statSync(path).mode & 0o777, 0o600)
  const frames = readRecording(path)
  assert.ok(frames.some((f) => f.snapshot.cols === 80))
  assert.ok(JSON.stringify(frames).includes('VISIBLE'))
  assert.equal(frames.at(-1).snapshot.cols, 96)
  const out = join(base, 'replay.html')
  htmlReplay(frames, out)
  assert.ok(readFileSync(out, 'utf8').includes('Content-Security-Policy'))
  const script = readFileSync(out, 'utf8')
    .split('<script>')[1]
    .split('</script>')[0]
  assert.doesNotThrow(() => new Script(script))
  assert.throws(() => htmlReplay(frames, out), /EEXIST/)
  const history = readHistory(binding.directory)
  assert.equal(history[0].exitCode, 3)
  assert.ok(!JSON.stringify(history).includes('VISIBLE'))
  writeFileSync(path, '{}\n')
  assert.throws(() => readRecording(path), /recording/i)
})
