// Fixed synthetic builds only. No PR archives, URLs or recorded user input.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { writeNotes } from '../examples/branch/build.mjs'
import { packageBranch } from '../packaging/branch.mjs'
import { serveBranch } from '../packaging/branch-server.mjs'

type Build = {
  image: string
  seed: string
  client: string
  server: string
  archive: string
}
type State = { status: number; notes: string[]; alert: string | null }
const short = 'n'.repeat(199)
const limit = short + '!'

export function comparison(base: Build, pr: Build, steps: State[][]) {
  for (const key of ['client', 'image', 'seed', 'server', 'archive'] as const) {
    for (const digest of [base[key], pr[key]])
      assert.match(digest, /^[0-9a-f]{64}$/)
    if (key === 'server' || key === 'archive')
      assert.notEqual(base[key], pr[key])
    else assert.equal(base[key], pr[key])
  }

  const initial = {
    status: 200,
    notes: ['Check the north fence', 'Refill the feeder', 'Call Ana'],
    alert: null,
  }
  const saved = { ...initial, notes: [...initial.notes, short] }
  const accepted = { ...initial, notes: [...saved.notes, limit] }
  const denied = { ...saved, status: 400, alert: 'Enter up to 200 characters' }
  // Only render verified fixture values. The last row is a fresh GET on each side.
  assert.deepEqual(steps, [
    [initial, initial],
    [saved, saved],
    [accepted, denied],
    [initial, { ...denied, status: 200 }],
  ])
  const actions = [
    'Load seed',
    'Add 199 characters',
    'Add 200 characters',
    'Read after base reset',
  ]
  const cell = (state: State) =>
    `<td>HTTP ${state.status} · ${state.notes.length}&nbsp;notes${state.alert ? '<br>' + state.alert : ''}</td>`
  const rows = steps.map(
    (pair, i) =>
      `<tr><th scope="row">${actions[i]}</th>${pair.map(cell).join('')}</tr>`,
  )
  return `<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Field notes · Base and synthetic PR</title>
<style>
body{max-width:62rem;margin:5vh auto;padding:0 3vw;color:#132840;font:16px/1.5 system-ui}
header{color:#176255;font-weight:700}h1{line-height:1.15;margin:.3em 0}
table{width:100%;border-collapse:collapse;table-layout:fixed;margin:1.5em 0}
th,td{text-align:left;vertical-align:top;padding:.7em;border-bottom:1px solid #cad6db;overflow-wrap:anywhere}
thead{background:#173449;color:white}tbody tr:nth-child(3){background:#fff1cf}
code{overflow-wrap:anywhere;font-size:13px}h2{font-size:1.15em}
td code{display:block;max-width:32ch}
@media(max-width:44rem){
  th,td{font-size:14px;padding:.6em .4em}
  h2+table,h2+table tbody,h2+table tr,h2+table td,h2+table th{display:block}
  h2+table thead{position:absolute;clip-path:inset(50%);width:1px;overflow:hidden}
  h2+table th{background:#173449;color:white}
  h2+table td::before{content:attr(data-build);font-weight:600}
  td code{max-width:none}
}
</style>
<header>Field notes / Synthetic PR review</header>
<h1>First difference at 200 characters</h1>
<p>Both guests saved a 199-character note. After we added <code>!</code> to reach the advertised limit, only the base saved it.</p>
<table><thead><tr><th>Action</th><th>Base</th><th>Synthetic PR</th></tr></thead>
<tbody>${rows.join('')}</tbody></table>
<p>Reset restored the base seed. The PR stayed live with its saved note and validation message.</p>
<h2>Build identities · SHA-256</h2>
<table><thead><tr><th>Artifact</th><th>Base</th><th>Synthetic PR</th></tr></thead>
<tbody><tr><th>Compiled server</th><td data-build="Base"><code>${base.server}</code></td><td data-build="Synthetic PR"><code>${pr.server}</code></td></tr>
<tr><th>Guest archive</th><td data-build="Base"><code>${base.archive}</code></td><td data-build="Synthetic PR"><code>${pr.archive}</code></td></tr></tbody></table>
<p>Shared Node image<br><code>${base.image}</code><br>SQLite seed<br><code>${base.seed}</code><br>React app.js<br><code>${base.client}</code></p></html>`
}

const digest = (file: string) => hash('sha256', readFileSync(file))
async function bundle(input: string, image: string, out: string) {
  const { inventory } = await packageBranch(input, image, out)
  const { sha256 } = JSON.parse(
    readFileSync('packaging/branch-profile.json', 'utf8'),
  )
  assert.equal(inventory.image.sha256, sha256, 'Expected the pinned Node image')
  assert.equal(digest(join(out, 'host', inventory.image.file)), sha256)
  const archive = digest(join(out, 'host/app.tar.gz'))
  assert.equal(archive, inventory.server.sha256)
  return {
    image: sha256,
    archive,
    client: digest(join(out, 'preview/app.js')),
    seed: digest(join(input, 'server/seed.db')),
    server: digest(join(input, 'server/server.mjs')),
  }
}

async function changeValidation(input: string) {
  const source = readFileSync('examples/branch/src/server.ts', 'utf8')
  const parts = source.split('text.length > 200')
  assert.equal(parts.length, 2, 'Expected one Field notes length check')
  await build({
    stdin: {
      contents: parts.join('text.length >= 200'),
      resolveDir: resolve('examples/branch/src'),
      loader: 'ts',
    },
    bundle: true,
    minify: true,
    platform: 'node',
    format: 'esm',
    outfile: join(input, 'server/server.mjs'),
  })
}

type Lab = Awaited<ReturnType<typeof serveBranch>>
async function open(browser: Browser, lab: Lab) {
  const context = await browser.newContext()
  context.setDefaultTimeout(45000)
  await context.route('**/*', (route) =>
    [lab.host, lab.preview].includes(new URL(route.request().url()).origin)
      ? route.continue()
      : route.abort(),
  )
  const host = await context.newPage()
  await host.goto(lab.host)
  const [tab] = await Promise.all([
    host.waitForEvent('popup'),
    host.getByRole('button', { name: 'Start' }).click(),
  ])
  const app = tab.frameLocator('iframe')
  await app.locator('li:nth-child(3):last-child').waitFor()
  assert.equal(new URL(tab.url()).origin, lab.preview)
  assert.equal(host.workers().length, 1)

  async function observe(text?: string): Promise<State> {
    let status
    if (text !== undefined) {
      await app.getByLabel('Note').fill(text)
      const [response] = await Promise.all([
        tab.waitForResponse(
          (reply) =>
            reply.url() === lab.preview + '/api/notes' &&
            reply.request().method() === 'POST',
        ),
        app.getByRole('button', { name: 'Add' }).click(),
      ])
      assert.ok(response.fromServiceWorker())
      assert.equal(response.request().postData(), JSON.stringify({ text }))
      status = response.status()
      if (response.ok()) await app.getByText(text, { exact: true }).waitFor()
      else await app.getByRole('alert').waitFor()
    }
    // Read SQLite independently of the React update after every action.
    const read = await app.locator('body').evaluate(async () => {
      const response = await fetch('/api/notes', {
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      })
      return { status: response.status, data: await response.json() }
    })
    assert.equal(read.status, 200)
    const notes = await app.locator('li').allTextContents()
    assert.match(read.data.server, /^Node v.* on linux arm64$/)
    assert.deepEqual(
      read.data.notes,
      notes.map((text, i) => ({ id: i + 1, text })),
    )
    const [alert] = await app.getByRole('alert').allTextContents()
    return { status: status ?? read.status, notes, alert: alert ?? null }
  }
  return { host, app, observe }
}

async function main() {
  const image = process.env.POTTY_BRANCH_BASE
  assert.ok(image, 'Set POTTY_BRANCH_BASE to the pinned Node image')
  const home = mkdtempSync(join(tmpdir(), 'potty-comparison-'))
  const labs: Lab[] = []
  let browser
  try {
    const input = await writeNotes(join(home, 'input'))
    const base = await bundle(input, image, join(home, 'base'))
    await changeValidation(input)
    const pr = await bundle(input, image, join(home, 'pr'))
    for (const name of ['base', 'pr'])
      labs.push(await serveBranch(join(home, name)))
    assert.equal(
      new Set(labs.flatMap((lab) => [lab.host, lab.preview])).size,
      4,
    )
    browser = await chromium.launch({
      executablePath: process.env.CHROME,
      env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      args: [
        '--no-proxy-server',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      ],
    })
    const [a, b] = await Promise.all([
      open(browser, labs[0]!),
      open(browser, labs[1]!),
    ])
    assert.notEqual(a.host.context(), b.host.context())
    const both = (text?: string) =>
      Promise.all([a.observe(text), b.observe(text)])
    const steps = [await both(), await both(short), await both(limit)]
    await a.host.getByRole('button', { name: 'Reset data' }).click()
    await a.app.locator('li:nth-child(3):last-child').waitFor()
    steps.push(await both())
    const report = comparison(base, pr, steps)
    writeFileSync('dist/branch-comparison.html', report)
    console.log(
      'Verified Field notes in Chromium',
      browser.version(),
      '· dist/branch-comparison.html',
    )
  } finally {
    await browser?.close()
    for (const lab of labs) lab.close()
    rmSync(home, { recursive: true, force: true })
  }
}

if (import.meta.main) await main()
