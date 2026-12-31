import assert from 'node:assert/strict'
import { test } from 'node:test'
import { importSamples, measureImports } from './branch-imports.ts'

test('the offline import probe rejects an unpinned disk before booting', async () => {
  await assert.rejects(
    measureImports(new Uint8Array(4096)),
    /pinned Python image/,
  )
})

test('import timings require all four stages and consistent bytecode counts', () => {
  assert.deepEqual(importSamples('107 1500 50 9 23 24\n'), {
    stdlibMs: 107,
    fastapiMs: 1500,
    uvicornMs: 50,
    setupMs: 9,
    cached: 23,
    modules: 24,
  })
  for (const bad of [
    '',
    '1 2 3 4 5',
    '1 2  4 1 1',
    '1 2 3e1 4 1 1',
    '1 2 3 4 1 1 7',
    '1 -2 3 4 2 2',
    '0 4 9 2 4 1',
    '3 6 8 2 0 0',
    '1 2 3 4 1 1\nextra',
  ]) {
    assert.throws(() => importSamples(bad), /import measurements/)
  }
})
