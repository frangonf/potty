import type { WorkFile, filePatch } from '@potty/session/environment'
import { readText } from './tools.ts'

export function equal(a: Uint8Array, b: Uint8Array) {
  return a.byteLength === b.byteLength && a.every((byte, i) => b[i] === byte)
}

// Avoid handing the native editor a million blank lines. Larger text
// remains available through the terminal, downloads and full patches.
export function inspectFile(bytes: Uint8Array) {
  if (bytes.length > 1048576) throw Error('Select a file up to 1 MiB.')
  let text: string
  try {
    text = readText(bytes)
  } catch {
    return { kind: 'binary' } as const
  }
  if (!fitsEditor(text)) return { kind: 'large' } as const
  // The textarea also treats standalone carriage returns as newlines.
  return { kind: 'text', text: text.replace(/\r/g, '\n') } as const
}

export function fitsEditor(text: string) {
  if (text.length > 1048576) return false
  let rows = 1
  const breaks = /[\r\n]/g
  while (breaks.test(text)) if (++rows > 20000) return false
  return true
}

export function savedChanges(
  before: WorkFile[],
  after: WorkFile[],
  diff: typeof filePatch,
) {
  const changed: WorkFile[] = []
  const binary: WorkFile[] = []
  let patch = ''
  if (before.length !== after.length) throw Error('Selected files changed.')
  for (const [i, file] of after.entries()) {
    const old = before[i]!
    if (old.path !== file.path) throw Error('Selected files changed.')
    if (equal(old.bytes, file.bytes)) continue
    changed.push(file)
    try {
      patch += diff(file.path, old.bytes, file.bytes)
    } catch (error) {
      if (
        inspectFile(old.bytes).kind !== 'binary' &&
        inspectFile(file.bytes).kind !== 'binary'
      )
        throw error
      binary.push(file)
    }
  }
  return { patch, binary, changed }
}

// Index pages once in linear time. Only the displayed slice gets split
// into strings and React nodes. Keep CRLF and surrogate pairs together.
export function patchPages(patch: string) {
  const pages = [0]
  let start = 0,
    lines = 0,
    boundary = 0
  for (let i = 0; i < patch.length; i++) {
    const code = patch.charCodeAt(i)
    if (code === 10) {
      boundary = i + 1
      lines++
    }
    if (lines < 320 && i + 1 - start < 32768) continue
    if (boundary > start) start = boundary
    else {
      if (
        (code >= 0xd800 && code <= 0xdbff) ||
        (code === 13 && patch.charCodeAt(i + 1) === 10)
      )
        continue
      start = i + 1
    }
    if (start < patch.length) pages.push(start)
    lines = 0
  }
  return pages
}
