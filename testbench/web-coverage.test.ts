import assert from 'node:assert/strict'
import { test } from 'node:test'
import { coveredSource } from './web-coverage.ts'

const range = (startOffset: number, endOffset: number, count = 1) => ({
  startOffset,
  endOffset,
  count,
})
const script = (source: string, ...ranges: ReturnType<typeof range>[][]) => ({
  source,
  functions: ranges.map((ranges) => ({ ranges })),
})

test('browser coverage respects nested V8 blocks and counts each position once', () => {
  // Offsets and lengths are UTF-16 code units. Whitespace is ignored.
  const source = 'a bc😀d\n'
  const first = script(source, [range(3, 6, 0), range(4, 6, 1)], [range(0, 8)])
  const second = script(source, [range(0, 8), range(2, 7, 0)], [range(3, 4)])
  assert.deepEqual(coveredSource([first]), { covered: 5, total: 6 })
  assert.deepEqual(coveredSource([second]), { covered: 2, total: 6 })
  for (const pages of [
    [first, second],
    [second, first, second],
  ])
    assert.deepEqual(coveredSource(pages), { covered: 6, total: 6 })
})

test('missing, changed or invalid browser coverage cannot inflate the report', () => {
  const valid = script('ab', [range(0, 2)])
  assert.throws(() => coveredSource([]))
  assert.throws(() => coveredSource([script('  ', [range(0, 2)])]))
  assert.throws(() => coveredSource([valid, script('ac', [range(0, 2)])]))
  assert.throws(() => coveredSource([{ functions: [] }]))
  for (const bad of [
    range(-1, 1),
    range(0, 3),
    range(1, 1),
    range(1, 0),
    range(0.1, 1),
    range(0, 1, -1),
  ])
    assert.throws(() => coveredSource([script('ab', [bad])]))
  assert.deepEqual(coveredSource([script('ab', [range(0, 2, 0)])]), {
    covered: 0,
    total: 2,
  })
})
