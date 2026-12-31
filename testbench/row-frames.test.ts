import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeFrame, decodeFrame } from '../dist/runtime/apps/web/frames.mjs'
import { projectClient } from '../dist/runtime/apps/web/client.mjs'
import { serveWeb } from '../dist/runtime/apps/web/server.mjs'
import wire from '../dist/runtime/packages/protocol/wire.cjs'
import type { Snapshot } from '../packages/protocol/src/index.ts'
import type { Event, Provider } from '../packages/session/src/index.ts'
import type { HostEvent } from '../packages/sidecar/src/types.ts'

function frame(sequence: number) {
  const rows = 12
  const snapshot: Snapshot = {
    rows,
    cols: 32,
    isAltScreen: false,
    cursorRow: 0,
    cursorCol: 0,
    cursorVisible: true,
    visibleLines: Array.from({ length: rows }, (_, row) => ({
      row,
      text: 'x'.repeat(30),
    })),
    cells: Array.from({ length: rows * 30 }, (_, i) => ({
      row: Math.floor(i / 30),
      col: i % 30,
      width: 1,
      text: 'x',
    })),
  }
  return { type: 'snapshot' as const, sessionId: 'one', sequence, snapshot }
}

test('row updates preserve style-only edits, cursor, erasure, wide glyphs and skipped sequences', () => {
  const first = frame(1),
    next = frame(12)
  next.snapshot.cursorRow = 2
  next.snapshot.cells[0]!.italic = true
  next.snapshot.cells = next.snapshot.cells.filter(
    (c) => c.row !== 4 && c.row !== 5,
  )
  next.snapshot.cells.splice(120, 0, { row: 5, col: 0, width: 2, text: '界' })
  next.snapshot.visibleLines[4]!.text = ''
  next.snapshot.visibleLines[5]!.text = '界'
  const patch = encodeFrame(first, next)
  assert.equal(patch.type, 'rows')
  assert.ok(JSON.stringify(patch).length < JSON.stringify(next).length / 2)
  assert.deepEqual(decodeFrame(first, JSON.parse(JSON.stringify(patch))), next)
  assert.throws(() => decodeFrame(frame(3), patch))
  assert.throws(() => decodeFrame(first, { ...patch, sessionId: 'other' }))
  assert.throws(() => decodeFrame(first, { ...patch, sequence: 1 }))
  assert.throws(() =>
    decodeFrame(first, {
      ...patch,
      snapshot: { ...patch.snapshot, visibleLines: [{ row: 999, text: '' }] },
    }),
  )
  assert.throws(() =>
    decodeFrame(first, {
      ...patch,
      snapshot: {
        ...patch.snapshot,
        cells: [{ row: 3, col: 0, width: 1, text: 'xx' }],
      },
    }),
  )
})

test('fresh attachments, dense changes, resize, buffer switches and sparse input use full frames', () => {
  const first = frame(1)
  for (const change of [
    { cols: 40 },
    { rows: 18 },
    { isAltScreen: true },
    { visibleLines: [] },
    { cells: [] },
    { cells: [...first.snapshot.cells].reverse() },
  ]) {
    const next = frame(2)
    Object.assign(next.snapshot, change)
    assert.equal(encodeFrame(first, next).type, 'snapshot')
  }
  assert.equal(encodeFrame(undefined, first).type, 'snapshot')
})

test('the gateway uses only acknowledged bases, coalesces, and recovers a missed update', async (t) => {
  let notify!: (event: HostEvent) => void
  const manager = {
    open(receive: typeof notify) {
      notify = receive
      receive({
        type: 'ready',
        sessionId: 'one',
        version: wire.VERSION,
        name: 'test',
        pid: 1,
        readOnly: false,
        shell: { mode: 'clean', source: 'clean', executable: '/bin/bash' },
      })
      return { detach: async () => {} }
    },
  }
  const web = await serveWeb(manager, {
    root: '/tmp',
    profile: { mode: 'clean' },
    appOrigin: undefined,
  })
  t.after(() => web.close())
  const { origin, hash } = new URL(web.url)
  const post = async (path: string, data: object) => {
    const response = await fetch(origin + path, {
      method: 'POST',
      headers: {
        origin,
        authorization: 'Bearer ' + hash.slice(1),
        'content-type': 'application/json',
      },
      body: JSON.stringify(data),
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  const { id, frames } = await post('/open', {})
  assert.equal(frames, 'rows-v1')
  notify(frame(1))
  assert.deepEqual(await post('/next', { id, base: 0 }), [frame(1)])
  notify(frame(2))
  notify(frame(3))
  const [patch] = await post('/next', { id, base: 1 })
  assert.equal(patch.type, 'rows')
  assert.deepEqual(decodeFrame(frame(1), patch), frame(3))
  assert.deepEqual(await post('/next', { id, base: 1 }), [frame(3)])
  notify(frame(4))
  assert.deepEqual(await post('/next', { id }), [frame(4)])
  notify(frame(5))
  notify({ type: 'exit', sessionId: 'one', exitCode: 7 })
  const [final, exit] = await post('/next', { id, base: 4 })
  assert.deepEqual(final, frame(5))
  assert.equal(exit.exitCode, 7)

  // The client may lose its base just as the task ends. The pump stops at
  // exit or error, so the recovered full frame must arrive first.
  for (const end of [
    { type: 'exit', sessionId: 'one', exitCode: 7 },
    { type: 'error', message: 'lost' },
  ] as const) {
    const { id } = await post('/open', {})
    notify(frame(1))
    await post('/next', { id, base: 0 })
    notify(frame(2))
    const [delta] = await post('/next', { id, base: 1 })
    assert.equal(delta.type, 'rows')
    notify(end)
    const recovered = await post('/next', { id, base: 0 })
    assert.deepEqual(
      recovered.map((m: Event) => m.type),
      ['snapshot', end.type],
    )
    assert.deepEqual(recovered, [frame(2), end])
  }
})

test('client feeds consumers independent full screens and asks for a full frame after a gap', async () => {
  const first = frame(1),
    second = frame(2),
    third = frame(3)
  const polls = [
    [first],
    [encodeFrame(first, second)],
    [encodeFrame(first, third)],
    [third, { type: 'exit', exitCode: 0 }],
  ]
  const bases: number[] = []
  const done = Promise.withResolvers<void>()
  const client: Provider = projectClient('test', async (path, options) => {
    if (path === '/open')
      return Response.json({
        id: 's',
        ready: { type: 'ready' },
        frames: 'rows-v1',
      })
    if (path !== '/next') return Response.json({})
    bases.push(JSON.parse(String(options?.body)).base)
    assert.ok(polls.length)
    return Response.json(polls.shift())
  })
  const screens: number[] = []
  await client.open({}, (event: Event) => {
    if (event.type === 'error') done.reject(Error(event.message))
    if (event.type === 'exit') done.resolve()
    if (event.type === 'snapshot') {
      screens.push(event.sequence)
      assert.equal(event.snapshot.cells[0]?.text, 'x')
      event.snapshot.cells[0]!.text = 'mutated'
    }
  })
  await done.promise
  assert.deepEqual(bases, [0, 1, 2, 0])
  assert.deepEqual(screens, [1, 2, 3])
})
