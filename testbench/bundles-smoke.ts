import assert from 'node:assert/strict'
import type { Page } from 'playwright-core'
import { readFile } from 'node:fs/promises'
import { parseBundle } from '../dist/runtime/packages/protocol/bundle.mjs'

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
  const sorted = await parseBundle((await download()).toString())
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
  await button('Close bundles').click()
  console.log(
    'Offline bundles: review, guest files, export, three fresh comparisons, tamper rejection and bytewise sort passed',
  )
}
