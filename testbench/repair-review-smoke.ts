import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import type { BrowserContext } from 'playwright-core'
import { serveDemo } from '../packaging/demo.mjs'
import {
  createBundle,
  parseBundle,
} from '../dist/runtime/packages/protocol/bundle.mjs'
import { createPatch } from '../dist/runtime/packages/protocol/patch.mjs'
import { verifyPatch } from '../dist/runtime/packages/session/verify.mjs'

// The four buffers are the exact inputs to the Actions artifact upload.
export async function testRepairReview(
  context: BrowserContext,
  original: Buffer,
  smaller: Buffer,
  proposal: Buffer,
  proof: unknown,
) {
  const browser = context.browser()
  assert.ok(browser)
  const page = await browser.newPage()
  // JS infers optional gateway settings as required. Supply only the loopback port.
  const demo = await serveDemo({ port: 0 } as Parameters<typeof serveDemo>[0])
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(30000)
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const status = (text: string | RegExp) =>
    page.getByRole('status').filter({ hasText: text }).waitFor()
  const artifact = {
    reduced: smaller.toString(),
    patch: proposal.toString(),
    failure: original.toString(),
    evidence: JSON.stringify(proof),
  }
  const load = (change: Partial<typeof artifact> = {}) =>
    page.getByLabel('Select four JSON files').setInputFiles(
      Object.entries({ ...artifact, ...change }).map(([name, text]) => ({
        name: name + '.json',
        mimeType: 'application/json',
        buffer: Buffer.from(text),
      })),
    )
  let workers = 0
  page.on('worker', () => workers++)
  let requests = 0
  page.on('request', (request) => {
    requests++
    const { origin, pathname } = new URL(request.url())
    if (
      origin !== demo.origin ||
      request.method() !== 'GET' ||
      ![
        '/review.html',
        '/review.mjs',
        '/review.css',
        '/potty/worker.mjs',
        '/potty/unkernel.wasm',
      ].includes(pathname)
    )
      errors.push('Unexpected request')
  })
  try {
    assert.equal((await page.goto(demo.origin + '/review.html'))?.status(), 200)
    await page.getByRole('heading', { name: 'Review a CI repair' }).waitFor()
    const before = requests
    const base = await parseBundle(artifact.failure)
    const trace = await page.evaluateHandle(() => {
      const calls: string[][] = []
      const workers = new Set<Worker>()
      Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
        apply(target, worker, args) {
          const { method, payload } = args[0]
          workers.add(worker)
          if (method !== 'recipe' || payload.recipe !== 'filter')
            throw Error('Unexpected guest request')
          calls.push(
            payload.files.map((file: { bytes: Uint8Array }) =>
              btoa(String.fromCharCode(...file.bytes)),
            ),
          )
          return Reflect.apply(target, worker, args)
        },
      })
      return () => ({ workers: workers.size, calls })
    })
    await load({ patch: artifact.patch.replace('filter.sh', 'expected.txt') })
    await status(/patch.json must change only/)
    await load({
      evidence: JSON.stringify({
        ...JSON.parse(artifact.evidence),
        passed: false,
      }),
    })
    await status(/evidence.json is invalid/)
    await load({ reduced: artifact.failure })
    await status(/reduced.json must keep/)
    assert.equal(await button('Verify both scripts').count(), 0)
    await load()
    await status(/No script has run/)
    const spaces = page.getByRole('checkbox', { name: 'Show spaces' })
    await spaces.check()
    assert.equal(
      await page.locator('pre').filter({ hasText: '500··retry↵' }).count(),
      2,
    )
    await spaces.uncheck()
    assert.equal(workers, 0)
    assert.equal(requests, before)
    assert.equal(await button('Run reduced case').isEnabled(), false)
    await page.setViewportSize({ width: 360, height: 720 })
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    )
    await page.setViewportSize({ width: 1280, height: 900 })

    await button('Run original').click()
    await status(/Original failure reproduced/)
    await page.getByText('First difference · line 2').waitFor()
    assert.equal(workers, 1)

    await button('Verify both scripts').click()
    await status(/Proposal passed.*CI evidence matches/)
    const pending = page.waitForEvent('download')
    await button('Download local evidence').click()
    assert.equal(
      await readFile(await (await pending).path(), 'utf8'),
      artifact.evidence,
    )
    await button('Run reduced case').click()
    await status(/Reduced case reproduced the same mismatch/)
    const inputs = JSON.parse(artifact.failure).inputs
    const candidate = [
      Buffer.from(JSON.parse(artifact.patch).script).toString('base64'),
      ...inputs.slice(1),
    ]
    assert.deepEqual(await trace.evaluate((read) => read()), {
      workers: 4,
      calls: [inputs, inputs, candidate, JSON.parse(artifact.reduced).inputs],
    })
    assert.equal(workers, 4)

    // Produce a self-consistent false claim for a script which prints success.
    // The local check must disagree even when inspection passed.
    const patch = createPatch(base, "echo 'PASSED <img src=x>'\n")
    const falseProof = await verifyPatch(
      base,
      patch,
      async (files: { bytes: Uint8Array }[]) => ({
        exitCode: 0,
        stdout: Buffer.from(files[0]!.bytes).toString().startsWith('echo')
          ? base.files[2]!.bytes
          : Buffer.from('ok\n\ncreated\n'),
      }),
    )
    await load({ patch, evidence: JSON.stringify(falseProof) })
    await status(/No script has run/)
    assert.equal(await button('Download local evidence').count(), 0)
    assert.equal(await page.locator('img').count(), 0)
    await button('Verify both scripts').click()
    await status(/Proposal failed.*CI evidence differs/)
    assert.equal(workers, 6)

    // An internally consistent baseline with the wrong digest must stop
    // verification before the second guest, even when it still fails.
    const bogus = { exitCode: 0, stdout: Buffer.from('different\n') }
    const failure = await createBundle('filter', base.files, bogus)
    const stale = await parseBundle(failure)
    const bound = createPatch(stale, JSON.parse(artifact.patch).script)
    let runs = 0
    const staleProof = await verifyPatch(stale, bound, async () =>
      ++runs === 1 ? bogus : { exitCode: 0, stdout: base.files[2]!.bytes },
    )
    await load({ failure, patch: bound, evidence: JSON.stringify(staleProof) })
    await status(/No script has run/)
    await button('Verify both scripts').click()
    await status(/Proposal skipped/)
    assert.equal(workers, 7)
    assert.equal(await button('Download local evidence').count(), 0)

    await load()
    await status(/No script has run/)
    await page.route(
      '**/potty/unkernel.wasm',
      (route) => route.fulfill({ body: 'bad image' }),
      { times: 1 },
    )
    await button('Verify both scripts').click()
    await status(/Outcome unknown.*image digest mismatch/)
    assert.equal(workers, 8)
    // Hold the image request open until cancellation has reached the UI.
    const release = Promise.withResolvers<void>()
    await page.route(
      '**/potty/unkernel.wasm',
      async (route) => {
        await release.promise
        await route.abort()
      },
      { times: 1 },
    )
    try {
      const pendingImage = page.waitForRequest('**/potty/unkernel.wasm')
      await button('Verify both scripts').click()
      await pendingImage
      await button('Cancel run').click()
      await status(/Cancelled.*unknown/)
    } finally {
      release.resolve()
    }
    assert.equal(await button('Download local evidence').count(), 0)
    await button('Clear review').click()
    assert.equal(await button('Run original').count(), 0)
    assert.equal(workers, 9)
    assert.deepEqual(errors, [])
    console.log(
      'Offline CI review checked exact inputs, fresh workers, altered evidence, cancellation and unavailable outcomes',
    )
  } finally {
    await page.close()
    demo.close()
  }
}
