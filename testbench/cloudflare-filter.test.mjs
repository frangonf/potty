import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execute, readBounded } from '../services/verifier/src/provider.ts'
import { handle, approval } from '../services/verifier/src/api.ts'
import { createBundle } from '../packages/protocol/src/bundle.ts'

const bytes = (text) => new TextEncoder().encode(text)
const files = ['cut -d " " -f2 "$1"\n', '500  retry\n', 'retry\n'].map(
  (value, i) => ({
    path: ['filter.sh', 'input.txt', 'expected.txt'][i],
    bytes: bytes(value),
  }),
)
const failure = { exitCode: 0, stdout: bytes('\n') }
const bundle = await createBundle('filter', files, failure)
const url = 'https://private.example.invalid/run'
const token = 'only-for-synthetic-fixture-tests'
async function request(body = bundle, hash, secret = token) {
  return new Request(url, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + secret,
      'x-potty-approval': hash ?? (await approval(url, body)),
    },
    body,
  })
}

test('invalid, unapproved and unsupported work launches zero guests', async () => {
  let runs = 0
  const run = async () => {
    runs++
    return failure
  }
  const wrong = await createBundle('sort', [files[1]], {
    exitCode: 0,
    stdout: files[1].bytes,
  })
  for (const req of [
    await request(bundle, undefined, 'bad'),
    await request(bundle, await approval(url + '-other', bundle)),
    await request(bundle + ' ', await approval(url, bundle)),
    await request(wrong),
    await request('{}'),
    await request('x'.repeat(600000)),
    new Request(url),
  ]) {
    const res = await handle(req, { POTTY_TOKEN: token }, run)
    assert.ok(res.status >= 400)
  }
  assert.equal((await handle(await request(), {}, run)).status, 403)
  assert.equal(runs, 0)
})

test('compare output externally, report drift and never echo the script or oracle', async () => {
  for (const success of [false, true]) {
    let calls = 0
    const response = await handle(
      await request(),
      { POTTY_TOKEN: token },
      async (script, input) => {
        calls++
        assert.deepEqual(script, files[0].bytes)
        assert.deepEqual(input, files[1].bytes)
        return success ? { exitCode: 0, stdout: files[2].bytes } : failure
      },
    )
    assert.equal(calls, 1)
    assert.equal(response.status, 200)
    const text = await response.text()
    assert.doesNotMatch(text, /retry|cut -d|synthetic-fixture/)
    const result = JSON.parse(text)
    assert.equal(result.passed, success)
    assert.equal(result.matches, !success)
  }
  const failed = await handle(
    await request(),
    { POTTY_TOKEN: token },
    async () => {
      throw Error('sensitive output')
    },
  )
  assert.equal(failed.status, 502)
  assert.doesNotMatch(await failed.text(), /sensitive/)
})

test('oversized output from either stream is reported apart from sandbox faults', async () => {
  for (const noisy of ['stdout', 'stderr']) {
    let destroyed = 0
    const response = await handle(
      await request(),
      { POTTY_TOKEN: token },
      (script, input) =>
        execute(
          {
            images: { filter: 'trusted-image' },
            start() {},
            async exec(cmd) {
              if (cmd[1] === 'chmod') return { exitCode: Promise.resolve(0) }
              const output = (name) =>
                new Response(name === noisy ? 'x'.repeat(65537) : '').body
              return {
                exitCode: Promise.resolve(0),
                stdout: output('stdout'),
                stderr: output('stderr'),
              }
            },
            async destroy() {
              destroyed++
            },
          },
          { async writeFile() {} },
          script,
          input,
        ),
    )
    assert.equal(response.status, 422, noisy)
    assert.equal(await response.text(), '')
    assert.equal(destroyed, 1)
  }
})

test('fresh image, no network, fixed argv, no secret or oracle, always destroy', async () => {
  for (const fail of ['none', 'stage', 'overflow', 'exec', 'interrupt']) {
    let destroyed = 0
    const written = new Map()
    const fs = {
      async writeFile(path, content) {
        if (fail === 'stage') throw Error('failure')
        written.set(path, content)
      },
    }
    const container = {
      images: { filter: 'trusted-image' },
      running: false,
      start(options) {
        assert.deepEqual(options, {
          image: 'trusted-image',
          enableInternet: false,
        })
      },
      async exec(cmd, opts) {
        if (cmd[1] === 'chmod') return { exitCode: Promise.resolve(0) }
        assert.deepEqual(cmd, [
          '/bin/busybox',
          'sh',
          '/work/filter.sh',
          '/work/input.txt',
        ])
        assert.equal(opts.cwd, '/work')
        assert.equal(opts.user, '65534:65534')
        assert.deepEqual(opts.env, { LC_ALL: 'C' })
        assert.ok(opts.signal)
        if (fail === 'exec') throw Error('exec')
        return {
          exitCode: Promise.resolve(fail === 'interrupt' ? -1 : 0),
          stdout: new Response(
            fail === 'overflow' ? new Uint8Array(65537) : failure.stdout,
          ).body,
          stderr: new Response('').body,
        }
      },
      async destroy() {
        destroyed++
      },
    }
    const pending = execute(container, fs, files[0].bytes, files[1].bytes)
    if (fail === 'none') {
      assert.deepEqual(await pending, failure)
      assert.deepEqual(
        [...written],
        files.slice(0, 2).map((f) => ['/work/' + f.path, f.bytes]),
      )
    } else await assert.rejects(pending)
    assert.equal(destroyed, 1)
  }
  await assert.rejects(readBounded(new Response('long').body, 1))
})

test('client review displays the exact recipient and file bytes without network access', async () => {
  const { prepare } = await import('../services/verifier/client.mjs')
  const preview = await prepare(url, bundle)
  assert.equal(preview.approval, await approval(url, bundle))
  assert.equal(preview.endpoint, url)
  assert.equal(preview.files['expected.txt'], 'retry\n')
  await assert.rejects(prepare(url.replace('https', 'http'), bundle))
  await assert.rejects(prepare(url + '?token=unsafe', bundle))
})

test(
  'the deadline destroys a guest when a descendant keeps an output pipe open',
  { timeout: 3000 },
  async () => {
    const started = Promise.withResolvers()
    let destroyed = false
    const stop = new AbortController()
    const pending = execute(
      {
        images: { filter: 'trusted-image' },
        start() {},
        async exec(cmd) {
          if (cmd[1] === 'chmod') return { exitCode: Promise.resolve(0) }
          return {
            exitCode: Promise.resolve(0),
            stdout: new ReadableStream({
              start() {
                started.resolve()
              },
            }),
            stderr: new Response('').body,
          }
        },
        async destroy() {
          destroyed = true
        },
      },
      { async writeFile() {} },
      files[0].bytes,
      files[1].bytes,
      stop.signal,
    )
    await started.promise
    stop.abort()
    await assert.rejects(pending, { name: 'AbortError' })
    assert.ok(destroyed)
  },
)
