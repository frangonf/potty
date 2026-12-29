import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import * as fc from 'fast-check'
import {
  reserveJob,
  finishJob,
  readReceipt,
} from '../dist/runtime/packages/sidecar/receipts.mjs'
import { generation } from './generation.ts'

const key = (n: number) =>
  'aaaa0000-0000-4000-8000-' + String(n).padStart(12, '0')
type Result =
  | { state: 'unknown' }
  | { state: 'exited'; exitCode: number }
  | { state: 'signaled'; signal: number }
const step = fc.record({
  action: fc.constantFrom('reserve', 'finish', 'signal', 'wrong owner', 'read'),
  job: fc.nat(2),
  code: fc.nat(255),
})

test('SQLite agrees with a write-once receipt model across duplicates and independent readers', () =>
  fc.assert(
    fc.property(fc.array(step, { minLength: 4, maxLength: 20 }), (actions) => {
      const dir = mkdtempSync('/tmp/pt-jobs-')
      try {
        const ledger = new Map<number, Result>()
        for (const { action, job, code } of actions) {
          const id = key(job),
            sessionId = key(10 + job)
          const current = ledger.get(job)
          if (action === 'reserve') {
            if (current)
              assert.throws(
                () => reserveJob(dir, id, key(99)),
                /already reserved/,
              )
            else {
              reserveJob(dir, id, sessionId)
              ledger.set(job, { state: 'unknown' })
            }
          } else if (action === 'read') {
            if (!current)
              assert.throws(() => readReceipt(dir, id), /No recorded job/)
          } else {
            const owner = action === 'wrong owner' ? key(99) : sessionId
            const signal = action === 'signal' ? Math.max(1, code) : undefined
            const finish = () =>
              finishJob(dir, id, owner, { exitCode: code, signal })
            if (current?.state === 'unknown' && owner === sessionId) {
              finish()
              ledger.set(
                job,
                signal
                  ? { state: 'signaled', signal }
                  : { state: 'exited', exitCode: code },
              )
            } else assert.throws(finish, /Missing or completed|No recorded job/)
          }
          // Every call reopens the database. Verify all IDs after each write,
          // including an unsuccessful attempt against a different reservation.
          for (const [saved, result] of ledger)
            assert.deepEqual(readReceipt(dir, key(saved)), {
              id: key(saved),
              sessionId: key(10 + saved),
              ...result,
            })
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }),
    {
      ...generation(0x6a6f6273, 30),
      examples: [
        [
          [
            { action: 'reserve', job: 1, code: 0 },
            { action: 'wrong owner', job: 1, code: 0 },
            { action: 'signal', job: 1, code: 15 },
            { action: 'finish', job: 1, code: 0 },
            { action: 'reserve', job: 1, code: 1 },
          ],
        ],
      ],
    },
  ))

test('an aborted write preserves completed jobs and permits a retry only for the pending result', (t) => {
  const dir = mkdtempSync('/tmp/pt-retry-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  reserveJob(dir, key(1), key(11))
  finishJob(dir, key(1), key(11), { exitCode: 0 })
  const finished = readReceipt(dir, key(1))
  reserveJob(dir, key(2), key(12))
  const db = new DatabaseSync(join(dir, 'jobs.sqlite'))
  try {
    db.exec(
      "CREATE TRIGGER interrupt BEFORE UPDATE ON jobs BEGIN SELECT RAISE(ABORT, 'interrupted'); END",
    )
    assert.throws(
      () => finishJob(dir, key(2), key(12), { exitCode: 7 }),
      /interrupted/,
    )
    db.exec('DROP TRIGGER interrupt')
  } finally {
    db.close()
  }
  assert.deepEqual(readReceipt(dir, key(1)), finished)
  assert.equal(readReceipt(dir, key(2)).state, 'unknown')
  assert.throws(() => reserveJob(dir, key(2), key(99)), /already reserved/)
  finishJob(dir, key(2), key(12), { exitCode: 7 })
  assert.deepEqual(readReceipt(dir, key(2)), {
    id: key(2),
    sessionId: key(12),
    state: 'exited',
    exitCode: 7,
  })
})

test('a malformed completion cannot turn a pending reservation into an unreadable result', (t) => {
  const dir = mkdtempSync('/tmp/pt-finish-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  reserveJob(dir, key(1), key(11))
  for (const n of [-1, 1.5, 256, NaN]) {
    for (const result of [{ exitCode: n }, { exitCode: 0, signal: n }]) {
      assert.throws(
        () => finishJob(dir, key(1), key(11), result),
        /Invalid job receipt/,
      )
      assert.equal(readReceipt(dir, key(1)).state, 'unknown')
    }
  }
  finishJob(dir, key(1), key(11), { exitCode: 255, signal: 0 })
  assert.deepEqual(readReceipt(dir, key(1)), {
    id: key(1),
    sessionId: key(11),
    state: 'exited',
    exitCode: 255,
  })
})

test('reading an invalid stored status never reports a successful completion', (t) => {
  const dir = mkdtempSync('/tmp/pt-invalid-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  reserveJob(dir, key(1), key(11))
  const db = new DatabaseSync(join(dir, 'jobs.sqlite'))
  try {
    const set = db.prepare('UPDATE jobs SET exitCode=?,signal=?')
    for (const [code, signal] of [
      [-1, null],
      [256, null],
      [null, 1],
      [0, 0],
      [0, -1],
      [0, 256],
    ] as const) {
      set.run(code, signal)
      assert.throws(() => readReceipt(dir, key(1)), /Invalid job receipt/)
    }
  } finally {
    db.close()
  }
})
