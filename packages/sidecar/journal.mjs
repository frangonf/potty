import { lstatSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
/** @import { JournalEntry } from './src/types.ts' */

/**
 * @param {string} directory
 * @returns {JournalEntry[]}
 */
export function readHistory(directory) {
  const file = join(directory, 'history.json')
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (!info) return []
  if (
    !info.isFile() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o777) !== 0o600 ||
    info.size > 128 * 1024
  )
    throw new Error('Unsafe project history')
  const { version, entries } = JSON.parse(readFileSync(file, 'utf8'))
  if (version !== 1 || !Array.isArray(entries) || entries.length > 64)
    throw new Error('Invalid project history')
  return entries
}

// Only the project manager writes this summary. A missing end is unknown,
// never evidence that a session survived a manager failure.
/** @param {string} directory */
export function createJournal(directory) {
  let entries = readHistory(directory)
  /**
   * @param {JournalEntry} session
   * @param {Partial<JournalEntry>} [result]
   */
  return function commit(session, result = {}) {
    const { id, name, started, task } = session
    const entry = { id, name, started, task, ...result }
    const updated = [entry, ...entries.filter((item) => item.id !== id)].slice(
      0,
      64,
    )
    const tmp = join(directory, 'history-' + randomUUID() + '.tmp')
    try {
      writeFileSync(
        tmp,
        JSON.stringify({ version: 1, entries: updated }) + '\n',
        { mode: 0o600, flag: 'wx', flush: true },
      )
      renameSync(tmp, join(directory, 'history.json'))
      entries = updated
    } catch {
      return false
    }
    return true
  }
}
