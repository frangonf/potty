import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { TaskTranscript } from '../dist/runtime/packages/sidecar/transcript.mjs'
import wire from '../dist/runtime/packages/protocol/wire.cjs'
import host from '../dist/runtime/packages/sidecar/host.cjs'
import { readHistory } from '../dist/runtime/packages/sidecar/journal.mjs'

test('only explicit jobs can request text capture', () => {
  const request = { type: 'spawn', cols: 80, rows: 24, capture: true }
  assert.throws(() => wire.validateRequest(request))
  wire.validateRequest({ ...request, argv: ['/bin/true'] })
  assert.throws(() =>
    wire.validateRequest({ ...request, argv: ['/bin/true'], capture: 'true' }),
  )
  assert.throws(() =>
    wire.validateRequest({ type: 'transcript', sessionId: 'other' }),
  )
  assert.throws(() =>
    wire.validateTranscript({ text: '\x1b[2J', truncated: false }),
  )
  assert.throws(() =>
    wire.validateTranscript({ text: 'a', truncated: false, argv: [] }),
  )
})
test('streamed UTF-8 and CRLF survive splits, but a repaint cancels the entire capture', () => {
  const collect = (s) => {
    const capture = new TaskTranscript()
    for (const byte of Buffer.from(s)) capture.push(Uint8Array.of(byte))
    return capture.finish()
  }
  assert.deepEqual(collect('A💡\r\n\n\tB'), {
    text: 'A💡\n\n\tB',
    truncated: false,
  })
  for (const s of [
    '\x1b[2J',
    'a\rb',
    '\r',
    'a\b',
    '\x1b[8msecret',
    Buffer.from([255]),
    Buffer.from([194]),
  ])
    assert.equal(collect(s), null)
  const capture = new TaskTranscript()
  capture.push(Buffer.from('lost💡' + 'x'.repeat(65535)))
  assert.deepEqual(capture.finish(), {
    text: 'x'.repeat(65535),
    truncated: true,
  })
})
test('detached jobs expose opted-in output by ID only, outside journals and overview', async (t) => {
  const base = realpathSync(mkdtempSync('/tmp/pt-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'project')
  mkdirSync(root)
  const options = { stateRoot: join(base, 'state') }
  const binding = host.projectBinding(root, options)
  const manager = host.connectProject(binding, {
    cleanOnly: true,
    tasks: true,
    journal: true,
  })
  t.after(() => manager.close())
  const launch = async (command, capture) => {
    const conn = await manager.open(
      () => {},
      undefined,
      { mode: 'clean' },
      { argv: ['/bin/sh', '-c', command], capture },
    )
    await conn.detach()
    for (let i = 0; i < 200; i++) {
      const row = (await manager.overview()).history.find(
        (h) => h.id === conn.id,
      )
      if (row) return row
      await delay(15)
    }
    assert.fail('Missing job')
  }
  const captured = await launch(
    'sleep .05; printf "detached-payload\\n"; exit 7',
    true,
  )
  const viewer = host.connectProject(host.projectBinding(root, options), {
    cleanOnly: true,
    existingOnly: true,
  })
  t.after(() => viewer.close())
  assert.equal(captured.exitCode, 7)
  assert.equal(captured.captured, true)
  assert.deepEqual(await viewer.transcript(captured.id), {
    text: 'detached-payload\n',
    truncated: false,
  })
  assert.equal(await viewer.transcript(randomUUID()), null)
  for (const row of [
    await launch('echo private'),
    await launch("printf '\\033[2J'", true),
  ]) {
    assert.equal(row.captured, undefined)
    assert.equal(await viewer.transcript(row.id), null)
  }
  for (const obj of [await viewer.overview(), readHistory(binding.directory)])
    assert.doesNotMatch(JSON.stringify(obj), /detached-payload|private|argv/)
})
