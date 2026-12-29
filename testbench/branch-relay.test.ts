import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { serveBranch } from '../packaging/branch-server.mjs'

test('only the paired worker can contact its disposable relay', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'potty-pair-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const dir of ['host', 'preview']) {
    mkdirSync(join(root, dir))
    writeFileSync(
      join(root, dir, 'index.html'),
      '<meta name="potty-relay" content="" />',
    )
    writeFileSync(join(root, dir, 'branch-pair-worker.mjs'), 'export {}')
  }
  const url = 'http://127.0.0.1:8081'
  let selected,
    closed = 0
  const lab = await serveBranch(root, undefined, async (origin: string) => {
    selected = origin
    return {
      url,
      async close() {
        closed++
      },
    }
  })
  try {
    assert.equal(selected, lab.host)
    assert.match(await (await fetch(lab.host)).text(), /127\.0\.0\.1:8081/)
    for (const path of [
      lab.host,
      lab.preview,
      lab.preview + '/branch-pair-worker.mjs',
    ]) {
      const response = await fetch(path)
      assert.doesNotMatch(
        response.headers.get('content-security-policy')!,
        /8081/,
      )
      await response.body?.cancel()
    }
    const script = await fetch(lab.host + '/branch-pair-worker.mjs')
    assert.match(
      script.headers.get('content-security-policy')!,
      /connect-src 'self' http:\/\/127\.0\.0\.1:8081 ws:\/\/127\.0\.0\.1:8081;/,
    )
    await script.body?.cancel()
  } finally {
    await lab.close()
  }
  assert.equal(closed, 1)
  await assert.rejects(
    serveBranch(root, undefined, async () => ({
      url: 'https://other.invalid',
      async close() {
        closed++
      },
    })),
    /loopback relay/,
  )
  assert.equal(closed, 2)
})
