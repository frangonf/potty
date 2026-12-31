// Real browser Linux, two disposable, differently seeded synthetic reviews.
// The external consumer imports only the packed session package.
import assert from 'node:assert/strict'
import { trustedImage } from '../packaging/review-images.mjs'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { buildSync } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { writeNotes } from '../examples/branch/build.mjs'
import { packReview } from '../packaging/review.mjs'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import { serveReview } from '../packaging/review-server.mjs'
import { publishReview } from '../services/reviews/store.ts'

const root = mkdtempSync(join(tmpdir(), 'potty-composition-'))
const host = join(root, 'host')
const env = {
  HOME: root,
  TMPDIR: root,
  PATH: process.env.PATH,
  LANG: 'C.UTF-8',
}
let lab: Awaited<ReturnType<typeof serveReview>> | undefined
let browser: Browser | undefined
try {
  execFileSync(
    'pnpm',
    ['--filter', '@potty/session', 'pack', '--pack-destination', root],
    { env: { ...env, npm_config_offline: 'true' } },
  )
  const pkg = join(root, 'node_modules/@potty/session')
  mkdirSync(pkg, { recursive: true })
  const archive = readdirSync(root).find((f) => f.endsWith('.tgz'))!
  execFileSync(
    'tar',
    ['-xzf', join(root, archive), '--strip-components=1', '-C', pkg],
    { env },
  )
  mkdirSync(host)
  writeFileSync(
    join(host, 'index.html'),
    '<!doctype html><meta charset=utf-8><title>Two reviews</title><p></p><nav></nav><output></output><main></main><script type=module src=/main.js></script>',
  )
  writeFileSync(join(root, 'package.json'), '{"type":"module","private":true}')
  copyFileSync('examples/review-composition/main.ts', join(root, 'main.ts'))
  execFileSync(
    resolve('node_modules/.bin/tsc'),
    [
      '--ignoreConfig',
      '--strict',
      '--target',
      'es2024',
      '--module',
      'nodenext',
      '--noEmit',
      'main.ts',
    ],
    { cwd: root, env, stdio: 'inherit' },
  )
  buildSync({
    absWorkingDir: root,
    entryPoints: ['main.ts'],
    outfile: 'host/main.js',
    format: 'esm',
    bundle: true,
  })
  writeFileSync(
    join(root, 'install.mjs'),
    "import {copyGuestAssets,copyPreviewAssets} from '@potty/session/assets'; await copyGuestAssets('host/potty'); await copyPreviewAssets('preview',{hostOrigin:'https://owner.invalid'})",
  )
  execFileSync(process.execPath, ['install.mjs'], { cwd: root, env })

  async function review(name: string, pr: number) {
    const fixture = await writeNotes(join(root, name))
    if (name === 'back') {
      const db = new DatabaseSync(join(fixture, 'server/seed.db'))
      db.exec("UPDATE notes SET text='Backend seed' WHERE id=3")
      db.close()
    }
    return publishReview(join(host, 'reviews'), packReview(fixture), {
      repository: 'test/' + name,
      pr,
      sha: name[0]!.repeat(40),
      visibility: 'public',
      expiresAt: Date.now() + 600000,
    })
  }
  const front = await review('front', 7)
  const back = await review('back', 8)
  assert.notEqual(front.metadata.digest, back.metadata.digest)
  const plan = {
    version: 1,
    reviews: {
      front: { sha256: front.metadata.digest },
      back: { sha256: back.metadata.digest },
    },
    links: {
      notes: {
        from: { review: 'front', service: 'app' },
        to: { review: 'back', service: 'app' },
        health: '/api/notes',
      },
    },
  }
  const { source, image, profile } = trustedImage('node')
  const node = buildDiskPlan(image, '/runtime.erofs', profile.ranges)
  copyFileSync(source, join(host, 'runtime.erofs'))
  writeFileSync(
    join(host, 'config.json'),
    JSON.stringify({
      front: front.id,
      back: back.id,
      plan,
      node,
      preview: 'https://{slot}.preview.invalid',
    }),
  )
  lab = await serveReview(root)
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env,
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  })
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(45000)
  const click = (name: string) =>
    page.getByRole('button', { name, exact: true }).click()
  const app = page.frameLocator('main iframe').frameLocator('iframe')
  const note = (text: string) => app.getByText(text, { exact: true }).waitFor()
  async function submit(text: string) {
    await app.getByLabel('Note').fill(text)
    await app.getByRole('button', { name: 'Add' }).click()
  }
  await page.goto(lab.origin)
  await page.getByText('test/front', { exact: false }).waitFor()
  assert.equal(page.workers().length, 0)
  await click('Run both')
  await note('Call Ana')
  assert.equal(page.workers().length, 2)
  await click('Allow GET for up to 5 minutes')
  await note('Backend seed')
  await submit('Must be denied')
  await app.getByRole('alert').waitFor()
  await click('Revoke')
  await note('Call Ana')
  await click('Allow GET and POST for up to 5 minutes')
  await note('Backend seed')
  await submit('Saved on backend')
  await note('Saved on backend')
  assert.equal(await app.locator('li').count(), 4)
  await click('Revoke')
  await note('Call Ana')
  assert.equal(await app.locator('li').count(), 3)
  await click('Allow GET for up to 5 minutes')
  await note('Saved on backend')
  await click('Reset backend')
  await page.locator('output').filter({ hasText: 'Backend reset' }).waitFor()
  await note('Call Ana')
  await click('Allow GET for up to 5 minutes')
  await note('Backend seed')
  assert.equal(await app.locator('li').count(), 3)
  await Promise.all([
    ...page.workers().map((w) => w.waitForEvent('close')),
    click('Stop'),
  ])
  await page.locator('output').filter({ hasText: 'Disposed' }).waitFor()
  assert.equal(page.workers().length, 0)
  assert.equal(await page.locator('main iframe').count(), 0)
  assert.deepEqual(errors, [])
  console.log(
    'Packed composition verified with two Chromium Linux guests, isolated storage, scoped grants, revocation, reset and disposal',
  )
} finally {
  await browser?.close()
  await lab?.close()
  rmSync(root, { recursive: true, force: true })
}
