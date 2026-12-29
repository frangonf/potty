import { closeSync, lstatSync, openSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import wire from '../../protocol/src/wire.ts'

// An empty ledger is refused because its reservations may have been lost. Publish
// the file only once it has a table, so a crash cannot leave an empty one. The
// manager holds the project socket, so no other process creates it concurrently.
function create(file: string) {
  const draft = file + '.new'
  rmSync(draft, { force: true })
  closeSync(openSync(draft, 'wx', 0o600))
  const db = new DatabaseSync(draft)
  try {
    db.exec(
      'CREATE TABLE jobs(id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, exitCode INTEGER, signal INTEGER) STRICT',
    )
  } finally {
    db.close()
  }
  renameSync(draft, file)
}

// Directory ownership and permissions come from the project binding. Only a
// reservation may create the file. Status never takes a write lock.
function ledger(directory: string, mode: 'reserve' | 'finish' | 'status') {
  const file = join(directory, 'jobs.sqlite')
  let stat = lstatSync(file, { throwIfNoEntry: false })
  if (mode === 'reserve' && !stat) {
    create(file)
    stat = lstatSync(file)
  }
  if (!stat) throw Error('No recorded job receipts in this project')
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o777) !== 0o600 ||
    stat.size > 2 * 1024 * 1024
  )
    throw Error('Unsafe project receipts')
  return new DatabaseSync(file, {
    readOnly: mode === 'status',
    timeout: 250,
  })
}

// One committed insert before spawning. Never evict an ID to make space.
export function reserveJob(directory: string, id: string, sessionId: string) {
  const db = ledger(directory, 'reserve')
  try {
    const row = db
      .prepare(
        'INSERT OR IGNORE INTO jobs(id,sessionId) SELECT ?,? WHERE (SELECT COUNT(*) FROM jobs) < 4096',
      )
      .run(id, sessionId)
    if (!row.changes) {
      if (db.prepare('SELECT 1 FROM jobs WHERE id=?').get(id))
        throw Error('Job ID already reserved. Check status.')
      throw Error('Job receipt limit reached')
    }
  } finally {
    db.close()
  }
}

function isStatusByte(value: unknown): value is number {
  return wire.integer(value) && value >= 0 && value <= 255
}

export function finishJob(
  directory: string,
  id: string,
  sessionId: string,
  result: { exitCode: number; signal?: number },
) {
  // A completion is write-once. Never consume a reservation with a result
  // that status cannot read. The PTY reports zero for an ordinary exit.
  const { exitCode, signal = 0 } = result
  if (!isStatusByte(exitCode) || !isStatusByte(signal))
    throw Error('Invalid job receipt')
  const db = ledger(directory, 'finish')
  try {
    const row = db
      .prepare(
        'UPDATE jobs SET exitCode=?,signal=? WHERE id=? AND sessionId=? AND exitCode IS NULL',
      )
      .run(exitCode, signal || null, id, sessionId)
    if (!row.changes) throw Error('Missing or completed reservation')
  } finally {
    db.close()
  }
}

export function readReceipt(directory: string, id: string) {
  const db = ledger(directory, 'status')
  try {
    const row = db
      .prepare('SELECT sessionId,exitCode,signal FROM jobs WHERE id=?')
      .get(id)
    if (!row) throw Error('No recorded job with this receipt ID')
    const { sessionId, exitCode, signal } = row
    wire.validateReceiptId(sessionId)
    if (exitCode === null && signal === null)
      return { id, sessionId, state: 'unknown' }
    if (!isStatusByte(exitCode)) throw Error('Invalid job receipt')
    if (signal === null) return { id, sessionId, state: 'exited', exitCode }
    if (!isStatusByte(signal) || signal === 0)
      throw Error('Invalid job receipt')
    return { id, sessionId, state: 'signaled', signal }
  } finally {
    db.close()
  }
}
