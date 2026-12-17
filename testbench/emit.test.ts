import test from 'node:test'
import assert from 'node:assert/strict'
import { emit } from '../packaging/emit.mjs'

test('runtime emit preserves module boundaries and the browser wrapper', async () => {
  const cjs = emit(
    'wire.cts',
    'const version: number = 6; export = { version }',
  )
  const target = { exports: {} }
  new Function('module', cjs)(target)
  assert.deepEqual(target.exports, { version: 6 })
  const esm = emit('client.mts', 'export const version: number = 6')
  assert.equal(
    (await import('data:text/javascript,' + encodeURIComponent(esm))).version,
    6,
  )
  assert.match(emit('manager.mts', "import './worker.mjs'"), /worker\.mjs/)
})
