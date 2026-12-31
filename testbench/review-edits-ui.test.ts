import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filePatch } from '../packages/session/src/review-files.ts'
import {
  patchPages,
  savedChanges,
  inspectFile,
} from '../apps/review/src/edits.ts'

const file = (path: string, value: string) => ({
  path,
  bytes: new TextEncoder().encode(value),
})

test('bound patch pages by rendered lines and text without clipping exports', () => {
  const patch = '+\n'.repeat(1024 * 1024) + '-🪴'.repeat(32000) + '\r\n'
  const offsets = patchPages(patch)
  let total = 0
  for (const [i, offset] of offsets.entries()) {
    const text = patch.slice(offset, offsets[i + 1])
    assert.ok(text.length > 0 && text.length <= 32769)
    assert.ok(text.isWellFormed())
    assert.ok(text.split('\n').length <= 321)
    total += text.length
  }
  assert.equal(total, patch.length)
  assert.deepEqual(patchPages('hello\n'), [0])
})

test('full-size replacement fits the constrained heap check without per-line objects', () => {
  const before = new Uint8Array(1048576).fill(10)
  const after = new TextEncoder().encode('z\n'.repeat(524288))
  const patch = filePatch('blank.txt', before, after)
  const offsets = patchPages(patch)
  assert.ok(patch.startsWith('diff --git a/blank.txt b/blank.txt\n'))
  assert.ok(patch.includes('@@ -1,1048576 +1,524288 @@'))
  assert.ok(patch.endsWith('+z\n'))
  assert.equal(offsets.length, Math.ceil((1048576 + 524288 + 4) / 320))
})

test('export all selected text and explicitly separate changed binary files', () => {
  const original = [
    file('a', 'hello'),
    file('b', '\0'),
    file('c', 'old'),
    file('d', '\0'),
  ]
  const changed = [
    file('a', 'edited'),
    file('b', 'now text'),
    { path: 'c', bytes: Uint8Array.of(0xff) },
    file('d', '\0'),
  ]
  const result = savedChanges(original, changed, filePatch)
  assert.deepEqual(result.binary, changed.slice(1, 3))
  assert.deepEqual(result.changed, changed.slice(0, 3))
  assert.equal(
    result.patch,
    filePatch('a', original[0]!.bytes, changed[0]!.bytes),
  )
  assert.throws(() => savedChanges(original, changed.slice(1), filePatch))
  assert.throws(
    () =>
      savedChanges(original, changed, () => {
        throw Error('Read failed')
      }),
    /Read failed/,
  )
})

test('a guest file cannot create an unbounded line count in the text editor', () => {
  assert.deepEqual(inspectFile(file('txt', '\ufeffx\r\n').bytes), {
    kind: 'text',
    text: '\ufeffx\n',
  })
  assert.equal(inspectFile(Uint8Array.of(0xff)).kind, 'binary')
  assert.equal(inspectFile(new Uint8Array(1048576).fill(10)).kind, 'large')
  assert.equal(inspectFile(new Uint8Array(21000).fill(13)).kind, 'large')
})
