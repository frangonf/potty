import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { hash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { encodeReview } from '../packages/protocol/src/review.ts'
import { outputDirectory } from './fixture.mjs'

const digest = (bytes: Uint8Array) => hash('sha256', bytes)
const secret = 'PR-CONTROLLED-SENTINEL'
let browsers = process.env.PLAYWRIGHT_BROWSERS_PATH
function build(
  failure?: 'start' | 'document' | 'hang' | 'readiness' | 'policy',
) {
  const server = `
    import {createServer} from 'node:http'
    let count=0
    const service=createServer((req,res)=>{
      if(req.url==='/health') {
        if(++count>1 && ${failure === 'readiness'}) res.statusCode=503
        return res.end('ok')
      }
      res.end('Ready')
    })
    service.listen(Number(process.env.PORT),'127.0.0.1')
  `
  let html =
    '<!doctype html><body><script>fetch("/api").then(r=>r.text()).then(t=>{if(!navigator.onLine && t==="Ready") document.body.textContent=t})</script>'
  if (failure === 'document')
    html =
      '<!doctype html><input type=hidden><script>console.error("' +
      secret +
      '")</script>'
  if (failure === 'policy')
    html =
      '<!doctype html><body><script>fetch("/__potty/other.js").catch(()=>document.body.textContent="Denied")</script>'
  const service = (port: number) => ({
    port,
    paths: [port === 3010 ? '/api' : '/data'],
    health: '/health',
    argv: ['/usr/local/bin/node', 'index.mjs'],
  })
  return encodeReview(
    {
      version: 1,
      runtime: 'node',
      services: {
        api: { ...service(3010), dependsOn: ['db'] },
        db: service(3011),
        dev: service(3012),
      },
      development: 'dev',
      preview: { service: 'api' },
    },
    [
      { path: 'dist/index.html', bytes: Buffer.from(html) },
      {
        path: 'server/index.mjs',
        bytes: Buffer.from(
          failure === 'start'
            ? 'throw Error("' + secret + '")'
            : failure === 'hang'
              ? 'setInterval(()=>{},1000)'
              : server,
        ),
      },
    ],
  )
}

function fixture(t: TestContext) {
  outputDirectory()
  const root = mkdtempSync(join(realpathSync('.potty-dev'), 'probe-case-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  // The trusted driver must resolve its own helper and assets, even when
  // launched from an unrelated workspace with a matching file name.
  mkdirSync(join(root, 'testbench'))
  writeFileSync(
    join(root, 'testbench/review-probe-page.ts'),
    'throw Error("' + secret + '")',
  )
  const artifact = join(root, 'review.potty')
  function run(
    sha256: string,
    runtime = 'node',
    timeout = 120000,
    image?: string,
  ) {
    const args = [
      join(import.meta.dirname, 'review-compat-probe.ts'),
      '--artifact',
      artifact,
      '--sha256',
      sha256,
      '--runtime',
      runtime,
      '--timeout-ms',
      String(timeout),
    ]
    const result = spawnSync(process.execPath, args, {
      cwd: root,
      env: {
        HOME: root,
        TMPDIR: root,
        PATH: process.env.PATH,
        LANG: 'C.UTF-8',
        CHROME: process.env.CHROME,
        PLAYWRIGHT_BROWSERS_PATH: browsers,
        POTTY_BRANCH_BASE: runtime === 'node' ? image : undefined,
        POTTY_FASTAPI_BASE: runtime === 'fastapi' ? image : undefined,
      },
      timeout: timeout + 20000,
      encoding: 'utf8',
      maxBuffer: 8192,
    })
    assert.ifError(result.error)
    assert.equal(result.stderr, '')
    assert.ok(
      !result.stdout.includes(secret) && !result.stdout.includes(artifact),
    )
    assert.equal(result.stdout.trim().split('\n').length, 1)
    const report = JSON.parse(result.stdout)
    assert.equal(report.version, 1)
    assert.equal(result.status, report.status === 'passed' ? 0 : 1)
    assert.ok(Number.isInteger(report.durationMs))
    return report
  }
  return { artifact, root, run }
}

test('probe rejects invalid files, protocol, pins and unsupported runtime before launching a browser', (t) => {
  const { root, artifact, run } = fixture(t)
  const bytes = build()
  writeFileSync(artifact, bytes)
  const id = digest(bytes)
  assert.equal(run('not-a-digest').phase, 'input')
  assert.equal(run(id, 'node', 0).phase, 'input')
  assert.equal(run(id, 'unsupported').phase, 'input')
  assert.equal(run('0'.repeat(64)).phase, 'digest')
  assert.equal(run(id, 'fastapi').phase, 'runtime')
  assert.equal(run(id).phase, 'runtime')
  writeFileSync(join(root, 'base.erofs'), 'invalid')
  assert.equal(run(id, 'node', 5000, root).phase, 'runtime')
  const corrupt = Buffer.from(secret)
  writeFileSync(artifact, corrupt)
  assert.equal(run(digest(corrupt)).phase, 'protocol')
  truncateSync(artifact, 64 * 1024 * 1024 + 1)
  assert.equal(run(id).phase, 'input')
  rmSync(artifact)
  symlinkSync(join(root, 'base.erofs'), artifact)
  assert.equal(run(id).phase, 'input')
})

if (process.env.POTTY_PROBE_BROWSER === '1') {
  // The child has a brand-new HOME. Forward only the location of the
  // installed Playwright binaries when the operator has no CHROME override.
  if (!process.env.CHROME && !browsers) {
    const { chromium } = await import('playwright-core')
    browsers = resolve(chromium.executablePath(), '../../..')
  }
  for (const failure of [
    'start',
    'readiness',
    'hang',
    'document',
    'policy',
    undefined,
  ] as const) {
    test(
      'probe isolated guest ' + (failure ?? 'success'),
      { timeout: 150000 },
      (t) => {
        const { artifact, run } = fixture(t)
        const bytes = build(failure)
        writeFileSync(artifact, bytes)
        const id = digest(bytes)
        assert.ok(process.env.POTTY_BRANCH_BASE)
        const timeout = failure === 'hang' ? 8000 : 120000
        const result = run(id, 'node', timeout, process.env.POTTY_BRANCH_BASE)
        assert.equal(
          result.phase,
          failure === 'hang'
            ? 'timeout'
            : failure === 'start'
              ? 'startup'
              : (failure ?? 'complete'),
        )
        assert.equal(result.status, failure ? 'failed' : 'passed')
        assert.equal(result.sha256, id)
        assert.equal(result.bytes, bytes.length)
        assert.equal(result.services, 2)
        assert.equal(result.developmentSkipped, true)
        assert.equal(result.cleaned, true)
        if (!failure) {
          assert.equal(result.checked, 2)
          assert.equal(result.healthChecks, 2)
          assert.ok(result.startupMs > 0)
          assert.ok(result.documentMs > 0)
          assert.ok(result.readinessMs >= 0)
          assert.match(result.imageSha256, /^[a-f0-9]{64}$/)
        }
      },
    )
  }
  if (process.env.POTTY_FASTAPI_BASE)
    test(
      'probe installed FastAPI image and compiled Field notes',
      { timeout: 150000 },
      async (t) => {
        const { writeNotes } = await import('../examples/branch/build.mjs')
        const { packReview } = await import('../packaging/review.mjs')
        const { artifact, root, run } = fixture(t)
        const bytes = packReview(await writeNotes(join(root, 'project'), true))
        writeFileSync(artifact, bytes)
        const result = run(
          digest(bytes),
          'fastapi',
          120000,
          process.env.POTTY_FASTAPI_BASE,
        )
        assert.equal(result.phase, 'complete')
        assert.equal(result.checked, 1)
        assert.equal(result.healthChecks, 0)
        assert.equal(result.developmentSkipped, false)
        assert.equal(result.cleaned, true)
      },
    )
}
