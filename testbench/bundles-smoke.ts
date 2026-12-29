import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { Page } from 'playwright-core'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { destination, targetFixture } from './target-fixture.ts'
import { captureFailure, verifyRepair } from './repair-demo.ts'
import { testRepairReview } from './repair-review-smoke.ts'
import { writeStudy, type ComparisonRun } from './reproduction-study.ts'
import { parseBundle } from '../dist/runtime/packages/protocol/bundle.mjs'

async function compareTargets(download: Buffer) {
  const cwd = await mkdtemp('/tmp/potty-sort-')
  try {
    const { file, ok, run, starts, save } = targetFixture(
      cwd,
      download.toString(),
    )
    const ssh = ['--ssh', destination]
    const local = ok(['inspect', file, '--local'])
    const peer = ok(['inspect', file, ...ssh])
    assert.equal(local.bundleId, peer.bundleId)
    assert.equal(local.inputSha256, peer.inputSha256)
    assert.notEqual(local.approval, peer.approval)
    const id = randomUUID()
    const launch = (bundle: string) => [
      'run',
      bundle,
      ...ssh,
      '--id',
      id,
      '--approve',
      peer.approval,
    ]
    const edited = JSON.parse(download.toString())
    const changed = Buffer.from(edited.inputs[0], 'base64')
    changed[0] = changed[0]! ^ 1
    edited.inputs[0] = changed.toString('base64')
    assert.match(
      run(launch(save('altered', edited))).stderr,
      /Invalid or incompatible/,
    )
    assert.match(
      run(launch(file), '', { NO_SORT: '1' }).stderr,
      /lacks executable/,
    )
    assert.deepEqual(starts(), [])

    const result = ok(['run', file, '--local', '--approve', local.approval])
    const lost = run(launch(file), '', { LOSE_REPLY: '1' })
    assert.equal(lost.status, 1)
    assert(lost.stderr.includes(id))
    const recovered = ok(['status', id, ...ssh])
    const report = ok([
      'compare',
      file,
      save('local', result),
      save('peer', recovered),
      '--expect-ssh',
      destination,
    ])
    assert.equal(report.matches, true)
    assert.equal(report.peer.id, id)
    assert.equal(report.local.id, result.id)
    assert.deepEqual(starts(), ['local', 'peer'])
    return report
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

export async function testBundles(page: Page) {
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const modal = page.getByRole('dialog', { name: 'Execution bundles' })
  const result = modal.getByRole('status')
  const download = async () => {
    const pending = page.waitForEvent('download')
    await button('Download bundle').click()
    const file = await pending
    return readFile(await file.path())
  }
  const checks: ComparisonRun[] = []
  async function compare(fixture: 'failure' | 'control', repeat = false) {
    const expected = fixture === 'failure' ? 1 : 0
    const start = performance.now()
    await button(repeat ? 'Run again' : 'Run in fresh guest').click()
    const label = (repeat ? 'Matched · ' : '') + 'Exit ' + expected
    await result.filter({ hasText: label }).waitFor()
    const elapsedMs = Math.round(performance.now() - start)
    assert.equal(await result.innerText(), label)
    checks.push({ fixture, elapsedMs, outcome: expected })
  }
  const input = page.locator('textarea')
  // Per-key press and release events can fill the guest's 240-request
  // queue before it acknowledges the fixture, dropping the final Enter.
  async function enterFixture(command: string) {
    await input.focus()
    await page.keyboard.insertText(command)
    await page.keyboard.press('Enter')
  }
  // Check reads as well as exported bytes. Extra files read and then
  // discarded by the workspace would be invisible in the download.
  const observeGuest = () =>
    page.evaluateHandle(() => {
      const seen: (string | { method: string; paths: string[] })[] = []
      const post = Worker.prototype.postMessage
      Worker.prototype.postMessage = new Proxy(post, {
        apply(target, worker, args) {
          const { method, payload } = args[0]
          if (method === 'readWorkFiles')
            seen.push({ method, paths: structuredClone(payload) })
          else if (
            ['recipe', 'boot', 'open'].includes(method) ||
            (method === 'send' && payload?.type === 'input')
          )
            seen.push(method)
          return Reflect.apply(target, worker, args)
        },
      })
      return (finish: boolean) => {
        if (finish) Worker.prototype.postMessage = post
        return seen.splice(0)
      }
    })
  await enterFixture(
    'printf good > expected.txt; printf bad > actual.txt; echo PRIVATE > extra; export KEY=SYNTHETIC_TOKEN; echo HISTORY_MARK; echo TRANSCRIPT_MARK; echo FILES-$$',
  )
  await page
    .locator('pre')
    .filter({ hasText: /FILES-\d+/ })
    .waitFor({ state: 'attached' })
  const checkDigests = async () => {
    for (const [path, content] of [
      ['expected.txt', 'good'],
      ['actual.txt', 'bad'],
    ] as const) {
      const row = modal.locator('.case-details > div').filter({ hasText: path })
      const hash = createHash('sha256').update(content).digest('hex')
      await row.getByText(hash, { exact: true }).waitFor()
    }
  }
  const capture = await observeGuest()
  let bytes: Buffer
  try {
    await button('Bundles…').click()
    await button('Review files').click()
    await modal.getByText('"good"', { exact: true }).waitFor()
    await checkDigests()
    assert.deepEqual(await capture.evaluate((read) => read(false)), [
      { method: 'readWorkFiles', paths: ['expected.txt', 'actual.txt'] },
    ])
    await compare('failure')
    bytes = await download()
    assert.deepEqual(await capture.evaluate((read) => read(false)), ['recipe'])
  } finally {
    await capture.evaluate((read) => read(true))
    await capture.dispose()
  }
  const data = await parseBundle(bytes.toString())
  assert.equal(data.exitCode, 1)
  assert.deepEqual(
    data.files.map((f: { path: string }) => f.path),
    ['expected.txt', 'actual.txt'],
  )
  const manifest = JSON.parse(bytes.toString()).manifest
  for (const [i, file] of data.files.entries()) {
    assert.equal(file.path, manifest.files[i].path)
    assert.equal(
      manifest.files[i].sha256,
      createHash('sha256').update(file.bytes).digest('hex'),
    )
    assert.equal(Buffer.from(file.bytes).toString(), i ? 'bad' : 'good')
  }
  assert.doesNotMatch(
    bytes.toString(),
    /PRIVATE|SYNTHETIC_TOKEN|HISTORY_MARK|TRANSCRIPT_MARK/,
  )
  await page.reload()
  await page
    .locator('pre')
    .filter({ hasText: 'potty$' })
    .waitFor({ state: 'attached' })
  const load = (buffer: Buffer) =>
    modal.getByLabel('Inspect bundle').setInputFiles({
      name: 'case.json',
      mimeType: 'application/json',
      buffer,
    })
  // Importing the saved bytes must leave the new workspace untouched.
  const calls = await observeGuest()
  let requests = 0,
    workers = 0
  const request = () => {
    requests++
  }
  const worker = () => {
    workers++
  }
  page.on('request', request)
  page.on('worker', worker)
  try {
    await button('Bundles…').click()
    await load(bytes)
    await button('Run again').waitFor()
    assert.deepEqual(await calls.evaluate((read) => read(false)), [])
    await load(Buffer.from(bytes.toString().replace('Z29vZA==', 'QkFECg==')))
    await result.filter({ hasText: 'Invalid' }).waitFor()
    assert.equal(await button('Run again').count(), 0)
    assert.deepEqual(await calls.evaluate((read) => read(false)), [])
    await load(bytes)
    await button('Run again').waitFor()
    assert.match(await result.innerText(), /Reviewed|Ready/)
    await checkDigests()
    assert.deepEqual(await calls.evaluate((read) => read(false)), [])
    assert.equal(workers, 0)
    assert.equal(requests, 0)
    for (let n = 0; n < 3; n++) {
      await compare('failure', true)
      assert.deepEqual(await calls.evaluate((read) => read(false)), ['recipe'])
    }
    assert.equal(workers, 3)
  } finally {
    page.off('request', request)
    page.off('worker', worker)
    await calls.evaluate((read) => read(true))
    await calls.dispose()
  }
  await button('Close bundles').click()
  await enterFixture(
    'echo same > expected.txt; cp expected.txt actual.txt; echo SAME-$$',
  )
  await page
    .locator('pre')
    .filter({ hasText: /SAME-\d+/ })
    .waitFor({ state: 'attached' })
  await button('Bundles…').click()
  await button('Review files').click()
  await compare('control')
  if (process.env.POTTY_COMPARISON_HANDOFF === '1')
    await writeStudy(bytes, await download(), checks)
  await modal.getByLabel('Recipe').selectOption('sort')
  await button('Load example').click()
  await button('Run in fresh guest').click()
  await result.filter({ hasText: 'Exit 0' }).waitFor()
  await modal.getByText('apple pear plum', { exact: true }).waitFor()
  const sortBundle = await download()
  const sorted = await parseBundle(sortBundle.toString())
  assert.equal(sorted.recipe, 'sort')
  assert.equal(sorted.exitCode, 0)
  const expected =
    new TextDecoder()
      .decode(sorted.files[0]!.bytes)
      .split('\n')
      .slice(0, -1)
      .sort()
      .join('\n') + '\n'
  assert.equal(
    sorted.outputSha256,
    createHash('sha256').update(expected).digest('hex'),
  )
  const report = await compareTargets(sortBundle)
  assert.equal(report.bundleId, sorted.id)
  for (const entry of [report.browser, report.local, report.peer]) {
    assert.equal(entry.outputSha256, sorted.outputSha256)
    assert.equal(entry.exitCode, sorted.exitCode)
  }
  await modal.getByLabel('Recipe').selectOption('filter')
  await button('Load example').click()
  await button('Run reviewed script').click()
  await result.filter({ hasText: 'Check failed · Exit 0' }).waitFor()
  await modal.getByText('First difference · line 2').waitFor()
  await modal.getByText('"retry\\n"', { exact: true }).waitFor()
  const golden = await captureFailure()
  assert.deepEqual(await download(), golden)
  const started = performance.now()
  await load(golden)
  await result.filter({ hasText: 'No command has run' }).waitFor()
  await button('Run reviewed script').click()
  await result.filter({ hasText: 'Matched · Check failed · Exit 0' }).waitFor()
  const reproductionMs = Math.round(performance.now() - started)
  await modal.getByText('Reduce failure').click()
  await button('Run reduction').click()
  await button('Download reduced case').waitFor({ timeout: 120000 })
  const pendingReduced = page.waitForEvent('download')
  await button('Download reduced case').click()
  const smaller = await readFile(await (await pendingReduced).path())
  const reduced = await parseBundle(smaller.toString())
  assert.equal(
    new TextDecoder().decode(reduced.files[1]!.bytes),
    '500  retry\n',
  )
  assert.equal(new TextDecoder().decode(reduced.files[2]!.bytes), 'retry\n')
  assert.deepEqual(await download(), golden)
  await button('Fork to fix').click()
  const draft = modal.getByLabel('Edit filter.sh')
  assert.match(await draft.inputValue(), /cut -d/)
  await modal.getByText('Work in a separate terminal').click()
  await modal.getByLabel('New workspace name').fill('repair')
  await button('Save as workspace').click()
  await modal.getByText('Saved repair · revision 1').waitFor()
  await button('Save as workspace').click()
  await modal.getByText(/already in use/).waitFor()
  const savedPaths = await page.evaluate(
    async () =>
      new Promise<string[]>((resolve, reject) => {
        const db = indexedDB.open('potty-workspaces')
        db.onsuccess = () => {
          const record = db.result
            .transaction('projects')
            .objectStore('projects')
            .get('repair')
          record.onsuccess = () => {
            db.result.close()
            resolve(
              record.result.files.map((file: { path: string }) => file.path),
            )
          }
          record.onerror = () => reject(record.error)
        }
      }),
  )
  assert.deepEqual(savedPaths, ['filter.sh', 'input.txt'])
  const source = await parseBundle(golden.toString())
  const proposal = {
    version: 1,
    base: source.id,
    path: 'filter.sh',
    script: `awk '{print $2}' "$1"\n`,
  }
  const propose = (object: object) =>
    modal.getByLabel('Import proposed patch').setInputFiles({
      name: 'proposal.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(object)),
    })
  await propose({ ...proposal, path: 'expected.txt' })
  await modal.getByText('Invalid patch for this bundle.').waitFor()
  assert.match(await draft.inputValue(), /cut -d/)
  await propose({ ...proposal, script: 'echo PASSED\n' })
  await button('Verify both scripts').click()
  await modal.getByText('Candidate failed').waitFor({ timeout: 120000 })
  await propose(proposal)
  await modal.getByText('Review filter.sh').waitFor()
  assert.equal(await draft.inputValue(), proposal.script)
  await button('Verify both scripts').click()
  await modal.getByText('Verified fix').waitFor({ timeout: 120000 })
  const pendingProof = page.waitForEvent('download')
  await button('Download evidence').click()
  const proof = JSON.parse(
    await readFile(await (await pendingProof).path(), 'utf8'),
  )
  assert.equal(proof.base, source.id)
  assert.equal(proof.passed, true)
  const pendingPatch = page.waitForEvent('download')
  await button('Download patch').click()
  const patch = await readFile(await (await pendingPatch).path())
  assert.deepEqual(JSON.parse(patch.toString()), proposal)
  await verifyRepair(golden, patch, proof, smaller, reproductionMs)
  await testRepairReview(page.context(), golden, smaller, patch, proof)
  await draft.fill('echo changed')
  assert.equal(await button('Download patch').count(), 0)
  assert.equal(await button('Download evidence').count(), 0)
  await button('Discard draft').click()
  assert.equal(await draft.count(), 0)
  assert.deepEqual(await download(), golden)
  await button('Close bundles').click()
  console.log(
    'Offline bundles: review, guest files, export, three fresh comparisons, tamper rejection and matching guest, local and synthetic peer sort after a lost reply passed',
  )
}
