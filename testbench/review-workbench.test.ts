import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guestLinks, readText, writeText } from '../apps/review/src/tools.ts'
test('clickable terminal links target only the supplied guest ports', () => {
  const text =
    'http://localhost:3000/api/notes?active=1 https://127.0.0.1:8000/doc http://[::1]:8000/doc http://127.0.0.1:22 xhttp://localhost:3000/admin http://localhost:3000.evil/api http://localhost:3000@host.invalid http://localhost:3000//example.net'
  assert.deepEqual(
    guestLinks(text, { api: { port: 3000 }, docs: { port: 8000 } }),
    [
      { service: 'api', port: 3000, path: '/api/notes?active=1' },
      { service: 'docs', port: 8000, path: '/doc' },
    ],
  )
  assert.equal(
    guestLinks(
      Array.from({ length: 50 }, (_, i) => 'http://localhost:8000/' + i).join(
        ' ',
      ),
      { docs: { port: 8000 } },
    ).length,
    8,
  )
})
test('selected text keeps BOM and CRLF, and refuses binary or oversized input', () => {
  const bytes = new TextEncoder().encode('\uFEFFfirst\r\nsecond\r\n')
  assert.deepEqual(writeText(readText(bytes), bytes), bytes)
  assert.throws(() => readText(new Uint8Array([0xff])))
  assert.throws(() => readText(new Uint8Array(2)))
  assert.throws(() => writeText('a'.repeat(1024 * 1024 + 1), bytes))
})
