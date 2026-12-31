import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import {
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { packagePlatform } from '../packaging/platform.mjs'
import { packReview } from '../packages/session/src/node/review.mjs'
import { parseReview } from '../packages/protocol/src/review.ts'
import type { ReviewSummary } from '../apps/cli/src/review.ts'
import { outputDirectory } from './fixture.mjs'

const emitted = resolve('dist/runtime')
const secret = 'UNTRUSTED-SENTINEL'
function fixture(t: TestContext) {
  outputDirectory()
  const root = mkdtempSync(join(realpathSync('.potty-dev'), 'review-cli-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const workspace = join(root, 'build')
  mkdirSync(workspace)
  const home = join(root, 'forbidden-home')
  // Refuse child processes, network, unrelated paths, account files and
  // writes outside the requested output. No manager or user shell involved.
  function run(
    args: string[],
    options: { fail?: boolean; write?: boolean; portable?: string } = {},
  ) {
    const { portable, fail, write } = options
    const runtime = portable ? join(portable, 'lib') : emitted
    const response = spawnSync(
      portable ? join(portable, 'bin/potty') : process.execPath,
      portable ? args : [join(runtime, 'apps/cli/potty.mjs'), ...args],
      {
        cwd: workspace,
        env: {
          HOME: home,
          XDG_STATE_HOME: home,
          XDG_CONFIG_HOME: home,
          PATH: '/usr/bin:/bin',
          SHELL: join(home, 'never-run'),
          NODE_OPTIONS: [
            '--permission',
            '--allow-fs-read=' + JSON.stringify(runtime),
            '--allow-fs-read=' + JSON.stringify(workspace),
            '--allow-fs-read=' + JSON.stringify(process.execPath),
            ...(write ? ['--allow-fs-write=' + JSON.stringify(workspace)] : []),
          ].join(' '),
        },
        timeout: 10000,
        maxBuffer: 16384,
        encoding: 'utf8',
      },
    )
    assert.ifError(response.error)
    assert.equal(response.status, fail ? 1 : 0, response.stderr)
    assert.equal(fail ? response.stdout : response.stderr, '')
    assert.ok(!existsSync(home))
    const text = fail ? response.stderr : response.stdout
    assert.ok(!text.includes(secret) && !text.includes(root))
    return text
  }
  return { root, workspace, run }
}
test('emitted review CLI creates an editable offline counter and packs identical files to the CI builder', (t) => {
  const { workspace, run } = fixture(t)
  assert.match(run(['--help']), /potty review/)
  const help = run(['review', '--help'])
  for (const name of ['init', 'pack', 'inspect'])
    assert.match(help, new RegExp('potty review ' + name))
  assert.equal(JSON.parse(run(['review', '--help', '--json'])).version, 1)
  const project = 'Review sample'
  const output = 'Review candidate.potty'
  const init: ReviewSummary = JSON.parse(
    run(['review', 'init', project, '--json'], { write: true }),
  )
  const target = join(workspace, project)
  assert.deepEqual(readdirSync(target).sort(), ['app.json', 'dist', 'server'])
  assert.match(
    readFileSync(join(target, 'server/index.mjs'), 'utf8'),
    /node:sqlite/,
  )
  const expected = packReview(target)
  const info: ReviewSummary = JSON.parse(
    run(['review', 'pack', project, output, '--json'], { write: true }),
  )
  assert.deepEqual(info, init)
  assert.equal(info.version, 1)
  assert.equal(info.protocol, 1)
  assert.equal(info.runtime, 'node')
  assert.equal(info.network, 'offline')
  assert.equal(info.bytes, expected.length)
  assert.equal(info.sha256, hash('sha256', expected))
  assert.equal(info.files, 2)
  assert.equal(info.editableFiles, 1)
  assert.equal(info.preview.service, 'api')
  assert.equal(info.services[0]!.name, 'api')
  assert.equal(info.services[0]!.port, 3000)
  assert.equal(info.services[0]!.health, 'http')
  assert.equal(info.services[0]!.development, false)
  const file = join(workspace, output)
  assert.ok(readFileSync(file).equals(expected))
  assert.equal(lstatSync(file).mode & 0o077, 0)
  assert.equal(
    parseReview(expected).manifest.services.api?.health,
    '/api/count',
  )
  assert.deepEqual(
    JSON.parse(run(['review', 'inspect', output, '--json'])),
    info,
  )
  const text = run(['review', 'inspect', output])
  assert.match(text, /Node\.js/)
  assert.match(text, /api.*3000/)
  assert.match(text, new RegExp(info.sha256))
  assert.match(text, /untrusted/i)
  assert.deepEqual(readdirSync(workspace).sort(), [output, project])
})

test('service summaries follow startup order without printing executable arguments, files or raw parser errors', (t) => {
  const { workspace, run } = fixture(t)
  const target = join(workspace, 'app')
  run(['review', 'init', 'app'], { write: true })
  const file = join(target, 'app.json')
  const core = {
    argv: ['/bin/sh', '-c', 'echo ' + secret + ' > ran-on-host'],
    port: 3000,
    paths: ['/api'],
  }
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      runtime: 'fastapi',
      services: {
        api: { ...core, dependsOn: ['database'], health: '/private/' + secret },
        database: { ...core, paths: ['/data'], port: 3001 },
        dev: { ...core, paths: ['/'], port: 3002 },
      },
      development: 'dev',
      preview: { service: 'api' },
    }),
  )
  const output = secret + '.potty'
  const info: ReviewSummary = JSON.parse(
    run(['review', 'pack', 'app', output, '--json'], { write: true }),
  )
  assert.equal(info.runtime, 'fastapi')
  assert.deepEqual(
    info.services.map((service) => service.name),
    ['database', 'api', 'dev'],
  )
  assert.equal(info.services[2]!.development, true)
  assert.equal(info.services[0]!.health, 'listener')
  assert.match(run(['review', 'inspect', output]), /FastAPI/)
  assert.ok(!existsSync(join(workspace, 'ran-on-host')))
  writeFileSync(file, '{"attack":"' + secret + '"}invalid')
  const error = JSON.parse(
    run(['review', 'pack', 'app', 'bad.potty', '--json'], {
      fail: true,
      write: true,
    }),
  )
  assert.equal(error.error, 'pack')
  assert.ok(!existsSync(join(workspace, 'bad.potty')))
  for (const args of [
    [],
    ['pack', 'app'],
    ['inspect', output, 'other'],
    ['init', ''],
    ['open', output],
    ['--secret-' + secret],
  ])
    assert.match(run(['review', ...args], { fail: true }), /help/)
})

test('existing paths, links, nesting, corrupt and oversized files fail without altering the inputs', (t) => {
  const { workspace, run } = fixture(t)
  const target = join(workspace, 'app')
  const file = join(workspace, 'good.potty')
  run(['review', 'init', 'app'], { write: true })
  run(['review', 'pack', 'app', 'good.potty'], { write: true })
  const reject = (...args: string[]) =>
    run(['review', ...args], { fail: true, write: true })
  const before = readFileSync(file)
  reject('init', 'app')
  reject('pack', 'app', 'good.potty')
  reject('pack', 'app', 'app/dist/nested.potty')
  reject('pack', 'app', 'app/server/nested.potty')
  reject('pack', 'app', 'wrong.txt')
  symlinkSync('app', join(workspace, 'alias'))
  reject('init', 'alias/new')
  reject('pack', 'alias', 'linked.potty')
  reject('pack', 'app', 'alias/linked.potty')
  symlinkSync('good.potty', join(workspace, 'symlink.potty'))
  reject('inspect', 'symlink.potty')
  reject('pack', 'app', 'symlink.potty')
  const link = join(workspace, 'hardlink.potty')
  linkSync(file, link)
  reject('inspect', 'hardlink.potty')
  rmSync(link)
  const extra = join(target, 'server', 'file')
  linkSync(file, extra)
  reject('pack', 'app', 'hard.potty')
  rmSync(extra)
  symlinkSync(file, extra)
  reject('pack', 'app', 'soft.potty')
  rmSync(extra)
  const bad = join(workspace, 'bad.bin')
  writeFileSync(bad, secret)
  reject('inspect', 'bad.bin')
  truncateSync(bad, 64 * 1024 * 1024 + 1)
  reject('inspect', 'bad.bin')
  assert.deepEqual(readFileSync(file), before)
  assert.ok(before.equals(packReview(target)))
  assert.deepEqual(readdirSync(target).sort(), ['app.json', 'dist', 'server'])
})

test('relocated portable launcher runs the real review tools using only the packaged runtime closure', async (t) => {
  const { root, run, workspace } = fixture(t)
  const bundle = join(root, 'bundle')
  mkdirSync(join(bundle, 'runtime'), { recursive: true })
  copyFileSync(process.execPath, join(bundle, 'runtime/node'))
  writeFileSync(join(bundle, 'runtime/LICENSE'), 'Synthetic test installation')
  const { dependencies } = JSON.parse(
    readFileSync('packages/sidecar/package.json', 'utf8'),
  )
  // Review commands must never resolve native terminal dependencies.
  const pty = '@lydell/node-pty'
  const packages = Object.keys(dependencies).filter(
    (name) => !dependencies[name].startsWith('workspace:'),
  )
  const native = pty + '-' + process.platform + '-' + process.arch
  for (const name of [...packages, native]) {
    const path = join(bundle, 'node_modules', name)
    mkdirSync(path, { recursive: true })
    writeFileSync(
      join(path, 'package.json'),
      JSON.stringify({
        name,
        version: dependencies[name === native ? pty : name],
      }),
    )
  }
  const install = join(root, 'install')
  packagePlatform(bundle, install, { desktop: false })
  const portable = join(root, 'elsewhere')
  renameSync(install, portable)
  rmSync(bundle, { recursive: true })
  const dependency = join(portable, 'lib/node_modules/ws')
  assert.deepEqual(readdirSync(dependency).sort(), [
    'LICENSE',
    'index.js',
    'lib',
    'package.json',
  ])
  const sums = readFileSync(join(portable, 'SHA256SUMS'), 'utf8')
  for (const name of ['LICENSE', 'index.js', 'lib/websocket-server.js']) {
    const data = readFileSync(join(dependency, name))
    assert.ok(
      sums.includes(
        hash('sha256', data) + '  lib/node_modules/ws/' + name + '\n',
      ),
    )
  }
  // An invalid port fails after resolving the optional WebSocket server
  // but before binding. The Node permission model blocks workspace imports.
  const args = [
    'connect',
    '--origin',
    'http://127.0.0.1:5180',
    '--client-origin',
    'http://127.0.0.1:5173',
    '--ws-path',
    '/api/echo',
    '--port',
  ]
  assert.match(
    run([...args, '65536'], { portable, fail: true }),
    /Expected a port/,
  )
  if (process.env.POTTY_REVIEW_CLI_BROWSER === '1') {
    // Exercise the real packaged listener. Never include a pairing code
    // or a frontend key in test output, even on a failed assertion.
    const reservation = createServer().listen(0, '127.0.0.1')
    await once(reservation, 'listening')
    const address = reservation.address()
    reservation.close()
    await once(reservation, 'close')
    assert.ok(address && typeof address === 'object')
    const child = spawnSync(
      join(portable, 'bin/potty'),
      [...args, String(address.port), '--ttl', '1'],
      {
        cwd: workspace,
        env: {
          HOME: join(root, 'forbidden-home'),
          PATH: '/usr/bin:/bin',
          NODE_OPTIONS:
            '--permission --allow-net --allow-fs-read=' +
            JSON.stringify(join(portable, 'lib')),
        },
        timeout: 5000,
        maxBuffer: 8192,
        encoding: 'utf8',
      },
    )
    assert.equal(child.status, 0)
    assert.equal(child.stdout, '')
    assert.ok(child.stderr.includes('writable WebSocket access to /api/echo'))
    assert.ok(/^potty2\.[\w-]+$/m.test(child.stderr))
    assert.ok(/X-Potty-Key: [\w-]+/m.test(child.stderr))
  }
  const call = (...args: string[]) =>
    run(['review', ...args], { portable, write: true })
  assert.match(call('init', 'app'), /SQLite/)
  assert.match(call('pack', 'app', 'new.potty'), /SHA-256/)
  const local = run(['review', 'inspect', 'new.potty', '--json'])
  assert.equal(call('inspect', 'new.potty', '--json'), local)
  assert.ok(
    readFileSync(join(workspace, 'new.potty')).equals(
      packReview(join(workspace, 'app')),
    ),
  )
})

if (process.env.POTTY_REVIEW_CLI_BROWSER === '1')
  test(
    'the CLI counter opens through the local file picker, increments in SQLite and resets without an upload',
    { timeout: 150000 },
    async (t) => {
      assert.ok(
        process.env.POTTY_BRANCH_BASE,
        'Provide the trusted Node review image',
      )
      const { root, workspace, run } = fixture(t)
      run(['review', 'init', 'example'], { write: true })
      const info: ReviewSummary = JSON.parse(
        run(['review', 'pack', 'example', 'counter.potty', '--json'], {
          write: true,
        }),
      )
      const bytes = readFileSync(join(workspace, 'counter.potty'))
      const { buildReviewSite } = await import('../packaging/review-site.mjs')
      const { serveReview } = await import('../packaging/review-server.mjs')
      const { chromium } = await import('playwright-core')
      const site = join(root, 'site')
      await buildReviewSite(site, {
        host: 'https://owner.invalid',
        preview: 'https://{slot}.preview.invalid',
      })
      const lab = await serveReview(site)
      let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
      try {
        browser = await chromium.launch({
          executablePath: process.env.CHROME,
          chromiumSandbox: true,
          env: {
            HOME: root,
            TMPDIR: root,
            PATH: process.env.PATH,
            LANG: 'C.UTF-8',
          },
          args: [
            '--no-proxy-server',
            '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
          ],
        })
        const page = await browser.newPage()
        page.setDefaultTimeout(45000)
        let blocked = 0
        await page.route('**/*', async (route) => {
          const req = route.request()
          const url = new URL(req.url())
          if (
            req.method() !== 'GET' ||
            (url.origin !== lab.origin &&
              !url.hostname.endsWith('.localhost')) ||
            url.pathname.startsWith('/reviews/') ||
            url.href.includes('counter.potty')
          ) {
            blocked++
            return route.abort()
          }
          return route.continue()
        })
        await page.goto(lab.origin)
        await page.getByLabel('Review file', { exact: true }).setInputFiles({
          name: 'counter.potty',
          mimeType: 'application/octet-stream',
          buffer: bytes,
        })
        await page.getByRole('heading', { name: 'counter.potty' }).waitFor()
        await page.locator('details.manifest summary').click()
        await page.getByText(info.sha256, { exact: true }).waitFor()
        assert.equal(page.workers().length, 0)
        const click = (name: string) =>
          page.getByRole('button', { name, exact: true }).click()
        await click('Start review')
        const app = page
          .getByTestId('primary')
          .frameLocator('iframe')
          .frameLocator('iframe')
        const count = (n: number) =>
          app
            .locator('output')
            .filter({ hasText: new RegExp('^' + n + '$') })
            .waitFor()
        await count(0)
        await app.getByRole('button', { name: 'Add one' }).click()
        await count(1)
        await click('Reset')
        await click('Reset environment')
        await count(0)
        await click('Stop')
        await click('Stop review')
        await page.getByRole('button', { name: 'Start review' }).waitFor()
        assert.equal(blocked, 0)
        assert.equal(page.workers().length, 0)
        assert.deepEqual(readFileSync(join(workspace, 'counter.potty')), bytes)
      } finally {
        await browser?.close()
        await lab.close()
      }
    },
  )
