import assert from 'node:assert/strict'
import type { Page } from 'playwright-core'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { captureFailure, verifyRepair } from './repair-demo.ts'
import { parseBundle } from '../dist/runtime/packages/protocol/bundle.mjs'

async function checkLocalTarget(download: Buffer) {
  const cwd = await mkdtemp('/tmp/potty-sort-')
  try {
    const cli = fileURLToPath(
      new URL('../dist/runtime/apps/cli/potty.mjs', import.meta.url),
    )
    const env = {
      HOME: cwd,
      XDG_STATE_HOME: cwd,
      TMPDIR: cwd,
      PATH: '/usr/bin:/bin',
    }
    const call = (action: string, ...args: string[]) => {
      const flags = [cli, 'target', action, 'bundle.json', '--local', ...args]
      const r = spawnSync(process.execPath, flags, {
        cwd,
        env,
        encoding: 'utf8',
        timeout: 12000,
      })
      assert.equal(r.status, 0, r.stderr)
      return JSON.parse(r.stdout)
    }
    await writeFile(join(cwd, 'bundle.json'), download, {
      flag: 'wx',
      mode: 0o600,
    })
    const { approval } = call('inspect')
    return call('run', '--approve', approval)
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
  const input = page.locator('textarea')
  await input.focus()
  await page.keyboard.type(
    'printf good > expected.txt; printf bad > actual.txt; echo PRIVATE > extra; echo FILES-$$',
  )
  await page.keyboard.press('Enter')
  await page
    .locator('pre')
    .filter({ hasText: /FILES-\d+/ })
    .waitFor({ state: 'attached' })
  await button('Bundles…').click()
  await button('Review files').click()
  await modal.getByText('"good"', { exact: true }).waitFor()
  await button('Run in fresh guest').click()
  await result.filter({ hasText: 'Exit 1' }).waitFor()
  const bytes = await download()
  const data = await parseBundle(bytes.toString())
  assert.equal(data.exitCode, 1)
  assert.deepEqual(
    data.files.map((f: { path: string }) => f.path),
    ['expected.txt', 'actual.txt'],
  )
  await page.reload()
  await button('Bundles…').click()
  const load = (buffer: Buffer) =>
    modal.getByLabel('Inspect bundle').setInputFiles({
      name: 'case.json',
      mimeType: 'application/json',
      buffer,
    })
  await load(bytes)
  await button('Run again').waitFor()
  assert.match(await result.innerText(), /Reviewed|Ready/)
  for (let n = 0; n < 3; n++) {
    await button('Run again').click()
    await result.filter({ hasText: 'Matched · Exit 1' }).waitFor()
  }
  await load(Buffer.from(bytes.toString().replace('Z29vZA==', 'QkFECg==')))
  await result.filter({ hasText: 'Invalid' }).waitFor()
  assert.equal(await button('Run again').count(), 0)
  await button('Close bundles').click()
  await input.focus()
  await page.keyboard.type(
    'echo same > expected.txt; cp expected.txt actual.txt; echo SAME-$$',
  )
  await page.keyboard.press('Enter')
  await page
    .locator('pre')
    .filter({ hasText: /SAME-\d+/ })
    .waitFor({ state: 'attached' })
  await button('Bundles…').click()
  await button('Review files').click()
  await button('Run in fresh guest').click()
  await result.filter({ hasText: 'Exit 0' }).waitFor()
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
  const { createHash } = await import('node:crypto')
  assert.equal(
    sorted.outputSha256,
    createHash('sha256').update(expected).digest('hex'),
  )
  const local = await checkLocalTarget(sortBundle)
  assert.equal(local.bundleId, sorted.id)
  assert.equal(local.outputSha256, sorted.outputSha256)
  assert.equal(local.exitCode, sorted.exitCode)
  assert.equal(local.matches, true)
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
  await draft.fill('echo changed')
  assert.equal(await button('Download patch').count(), 0)
  assert.equal(await button('Download evidence').count(), 0)
  await button('Discard draft').click()
  assert.equal(await draft.count(), 0)
  assert.deepEqual(await download(), golden)
  await button('Close bundles').click()
  console.log(
    'Offline bundles: review, guest files, export, three fresh comparisons, tamper rejection and matching guest and local sort passed',
  )
}
