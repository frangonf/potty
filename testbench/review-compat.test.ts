import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  reviewManifest,
  serviceOrder,
} from '../packages/protocol/src/review.ts'

const fixture = new URL('../examples/review-compat/', import.meta.url)
const json = (name: string) =>
  JSON.parse(readFileSync(new URL(name, fixture), 'utf8'))

test('compatibility fixture declares three separate offline services', () => {
  const app = reviewManifest(json('app.json'))
  assert.equal(app.network, 'offline')
  assert.equal(app.runtime, 'node')
  assert.deepEqual(serviceOrder(app, false), ['static', 'hono', 'express'])
  assert.deepEqual(
    Object.values(app.services).map((s) => s.paths),
    [['/static'], ['/events'], ['/parcels']],
  )
  for (const service of Object.values(app.services)) assert(service.health)
})
test('compatibility example is private and pins its JS dependencies', () => {
  const pkg = json('package.json')
  assert.equal(pkg.private, true)
  const lock = readFileSync(new URL('pnpm-lock.yaml', fixture), 'utf8')
  for (const name of [
    'express',
    'hono',
    '@hono/node-server',
    '@vue/runtime-dom',
  ]) {
    const version = pkg.dependencies[name]
    assert.match(version, /^\d+\.\d+\.\d+$/)
    assert.ok(lock.includes(name + '@' + version))
  }
  assert(!lock.includes('requiresBuild: true'))
})
