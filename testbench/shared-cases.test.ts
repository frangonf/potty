import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createBundle,
  parseBundle,
  MAX_BUNDLE_BYTES,
} from '../packages/protocol/src/bundle.ts'
import worker from '../services/cases/worker.ts'

const token = 'a'.repeat(64)
const url = 'https://cases.invalid/cases/'
const text = await createBundle(
  'cmp',
  ['expected.txt', 'actual.txt'].map((path, i) => ({
    path,
    bytes: Uint8Array.of(65 + i),
  })),
  { exitCode: 1, stdout: new Uint8Array() },
)
const { id } = await parseBundle(text)
const path = url + id
const headers = {
  Authorization: 'Bearer ' + token,
  'Content-Type': 'application/json',
}
function fixture() {
  const entries = new Map<string, string>()
  const CASES = {
    async get(key: string) {
      const stored = entries.get(key)
      if (!stored) return null
      return { body: new Response(stored).body!, size: stored.length }
    },
    async put(key: string, contents: string, options: { onlyIf: Headers }) {
      assert.equal(options.onlyIf.get('If-None-Match'), '*')
      if (entries.has(key)) return null
      entries.set(key, contents)
      return {}
    },
  }
  const env = { CASE_TOKEN: token, CASES }
  const call = (method: string, body?: string, endpoint = path) =>
    worker.fetch(new Request(endpoint, { method, headers, body }), env)
  return { env, call, entries }
}

test('sharing requires the configured secret even for reads and rejects other routes', async () => {
  const { env, call } = fixture()
  const storage = () => assert.fail('unauthorized storage access')
  env.CASES.get = storage
  env.CASES.put = storage
  for (const method of ['GET', 'PUT']) {
    for (const authorization of [
      '',
      'Bearer ' + 'b'.repeat(64),
      'Basic ' + token,
    ]) {
      const response = await worker.fetch(
        new Request(path, {
          method,
          headers: { Authorization: authorization },
        }),
        env,
      )
      assert.equal(response.status, 401)
      assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
      assert.equal(response.headers.has('Access-Control-Allow-Origin'), false)
    }
  }
  for (const invalid of [
    url,
    path.replace('https:', 'http:'),
    url + 'A'.repeat(64),
    path + '?token=redacted',
    path + '/tail',
  ])
    assert.equal((await call('GET', undefined, invalid)).status, 404)
  for (const method of ['POST', 'OPTIONS', 'DELETE', 'HEAD'])
    assert.equal((await call(method)).status, 405)
  for (const bad of ['', 'weak']) {
    env.CASE_TOKEN = bad
    assert.equal(
      (
        await worker.fetch(
          new Request(path, { headers: { Authorization: 'Bearer ' + bad } }),
          env,
        )
      ).status,
      401,
    )
  }
})

test('validate upload media and declared byte count before persisting', async () => {
  const { env, entries } = fixture()
  const upload = (extra: Record<string, string>) =>
    worker.fetch(
      new Request(path, {
        method: 'PUT',
        headers: { ...headers, ...extra },
        body: text,
      }),
      env,
    )
  assert.equal((await upload({ 'Content-Encoding': 'gzip' })).status, 415)
  assert.equal((await upload({ 'Content-Type': 'text/plain' })).status, 415)
  for (const length of ['0', '5', '-1', '1e3']) {
    assert.equal((await upload({ 'Content-Length': length })).status, 400)
  }
  assert.equal(entries.size, 0)
  assert.equal(
    (await upload({ 'Content-Length': String(text.length) })).status,
    201,
  )
})

test('only canonical exact-ID bundles can be created once and fetched privately', async () => {
  const { call, entries } = fixture()
  assert.equal((await call('GET')).status, 404)
  for (const tampered of [
    '{}',
    text + '\n',
    '\ufeff' + text,
    text.replace('QQ==', 'Qw=='),
  ])
    assert.equal((await call('PUT', tampered)).status, 400)
  assert.equal((await call('PUT', text, url + '0'.repeat(64))).status, 400)
  assert.equal(entries.size, 0)
  assert.equal((await call('PUT', text)).status, 201)
  assert.equal((await call('PUT', text)).status, 409)
  const key = 'cases/' + id + '.json'
  assert.equal(entries.get(key), text)
  const response = await call('GET')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
  assert.equal(response.headers.has('Access-Control-Allow-Origin'), false)
  assert.equal(await response.text(), text)
  entries.set('cases/' + '0'.repeat(64) + '.json', text)
  assert.equal((await call('GET', undefined, url + '0'.repeat(64))).status, 502)
  entries.set(key, 'sensitive invalid data')
  const invalid = await call('GET')
  assert.equal(invalid.status, 502)
  assert.equal((await invalid.text()).includes('sensitive'), false)
})

test('bound actual body bytes independently of size metadata on upload and download', async () => {
  const { env, entries, call } = fixture()
  const put = (length?: string) => {
    const chunks = [new Uint8Array(MAX_BUNDLE_BYTES), new Uint8Array(1)]
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        const chunk = chunks.shift()
        if (chunk) c.enqueue(chunk)
        else c.close()
      },
    })
    const init = {
      method: 'PUT',
      body,
      duplex: 'half',
      headers: new Headers(headers),
    }
    if (length) init.headers.set('Content-Length', length)
    return worker.fetch(new Request(path, init), env)
  }
  for (const length of [undefined, '1', String(MAX_BUNDLE_BYTES + 1)])
    assert.equal((await put(length)).status, 413)
  assert.equal(entries.size, 0)
  env.CASES.get = async () => ({
    size: 1,
    body: new Response('x'.repeat(MAX_BUNDLE_BYTES + 1)).body!,
  })
  assert.equal((await call('GET')).status, 502)
  env.CASES.get = async () => {
    throw Error('internal message')
  }
  const failed = await call('GET')
  assert.equal(failed.status, 502)
  assert.equal((await failed.text()).includes('internal'), false)
})
