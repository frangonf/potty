import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  direct,
  gateway,
  networkOptions,
} from '../dist/runtime/packages/network/index.mjs'

const origin = 'https://app.example'
const token = 'a'.repeat(43)
test('networking requires explicit routes from a trusted page', () => {
  assert.equal(networkOptions(undefined, 'http://lan.test'), undefined)
  for (const endpoint of [
    'http://lan.test',
    'https://user@a.example/v1',
    'https://a.example/path?key=a',
    'https://a.example/#a',
    'file:///tmp/a',
    '/relative',
  ]) {
    assert.throws(() => direct({ endpoint }))
  }
  const api = direct({ endpoint: 'https://models.example/v1/responses' })
  assert.deepEqual(networkOptions(structuredClone(api), origin), api)
  assert.throws(() => networkOptions(api, 'http://lan.test'))
  assert.throws(() => networkOptions({ kind: 'unknown' }, origin))
  assert.throws(() =>
    networkOptions({ ...api, endpoint: 'file:///tmp' }, origin),
  )
})
test('gateway accepts only a same-origin path and separate capability', () => {
  for (const endpoint of [
    'https://other.example/',
    '//else.example',
    '/a/b?key=x',
    '/a/../b',
    '/a\\b',
    '/',
    '/a%2fb',
  ])
    assert.throws(() => gateway({ endpoint, token }))
  assert.throws(() => gateway({ token: 'abc' }))
  const route = gateway({ token })
  assert.deepEqual(
    networkOptions(
      { ...route, headers: { password: 'x' } },
      'http://127.0.0.1:5173',
    ),
    { kind: 'gateway', token, endpoint: '/potty/v1/responses' },
  )
  assert.throws(() => networkOptions({ ...route, token: '' }, origin))
})
