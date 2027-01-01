// Activate exactly the links emitted by the composite action against the
// installed product and authenticated fixture store. No hosted account.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { provision } from './review-https.ts'
import { assertDisplays } from './preview-cleanup-state.ts'
import { outputDirectory } from './fixture.mjs'

export async function openPublishedFixture(
  id: string,
  metadata: Uint8Array,
  artifact: Uint8Array,
  comment: string,
) {
  outputDirectory()
  const root = mkdtempSync(resolve('.potty-dev/review-ci-'))
  let browser: Browser | undefined
  let lab: Awaited<ReturnType<typeof provision>> | undefined
  try {
    lab = await provision(root, { published: { id, metadata, artifact } })
    assert.equal(lab.review, id)
    const links = Array.from(
      comment.matchAll(
        /\[(Open application|Open workspace|Terminal)\]\(([^)]+)\)/g,
      ),
      (match) => new URL(match[2]!),
    )
    assert.equal(links.length, 3)
    const expected = [
      ['app', 'Application'],
      ['split', 'Split'],
      ['terminal', 'Workbench'],
    ] as const
    for (const [i, url] of links.entries()) {
      assert.equal(url.origin, lab.origin)
      assert.equal(url.pathname, '/')
      assert.deepEqual(
        [...url.searchParams],
        [
          ['review', id],
          ['base', 'f'.repeat(64)],
          ['view', expected[i]![0]],
        ],
      )
    }
    const args = await lab.start()
    browser = await chromium.launch({
      executablePath: process.env.CHROME,
      env: {
        HOME: root,
        TMPDIR: root,
        PATH: process.env.PATH,
        LANG: 'C.UTF-8',
      },
      args,
    })
    const page = await browser.newPage({
      viewport: { width: 1360, height: 840 },
    })
    page.setDefaultTimeout(45000)
    const errors: string[] = []
    const app = page
      .getByTestId('primary')
      .frameLocator('iframe')
      .frameLocator('iframe')
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true })
    page.on('pageerror', (error) => errors.push(error.message))
    const primary = '/reviews/' + id
    const anonymous = page.waitForResponse(
      (r) => new URL(r.url()).pathname === primary + '.json',
    )
    await page.goto(links[0]!.href)
    assert.equal((await anonymous).status(), 403)
    await page.getByRole('alert').waitFor()
    assert.equal(await button('Start review').count(), 0)
    assert.equal(page.workers().length, 0)
    await page.context().addCookies([lab.cookie])
    for (const [i, url] of links.entries()) {
      const delivery = page.waitForResponse(
        (r) => new URL(r.url()).pathname === primary + '.bin',
      )
      await page.goto(url.href)
      const binary = await delivery
      assert.equal(binary.status(), 200)
      assert.equal(binary.headers()['cache-control'], 'private, no-store')
      await page.getByText('Private artifact', { exact: true }).waitFor()
      // The nonexistent comparison link must not prevent a verified primary.
      await page.getByText(/Base review unavailable/).waitFor()
      assert.equal(page.workers().length, 0)
      await button('Start review').click()
      const [mode, label] = expected[i]!
      await page.getByTestId('primary').waitFor()
      assert.equal(await button(label).getAttribute('aria-pressed'), 'true')
      const shell = page.getByTestId('primary').locator('.shell textarea')
      if (mode === 'terminal') {
        await shell.waitFor({ state: 'attached' })
        assert.equal(await page.locator('iframe').count(), 0)
        await button('Application').click()
      } else if (mode === 'split') await shell.waitFor({ state: 'attached' })
      await app.getByRole('heading', { name: 'Workshop tasks' }).waitFor()
      await app.getByText('0 of 2 completed').waitFor()
      await app.getByRole('button', { name: 'Test the lights' }).click()
      await app.getByText('1 of 2 completed').waitFor()
      assert.equal(page.workers().length, 1)
      if (i === 1)
        await page.screenshot({
          path: join('.potty-dev', 'review-ci-workspace.png'),
        })
      await button('Stop').click()
      await Promise.all([
        page.workers()[0]!.waitForEvent('close'),
        button('Stop review').click(),
      ])
      await button('Start review').waitFor()
      assert.equal(page.workers().length, 0)
      await assertDisplays(page.context(), [])
    }
    assert.deepEqual(errors, [])
    assert.deepEqual(lab.leaks, [])
    console.log(
      'Opened all three published links via authenticated HTTPS and verified the compiled guest and disposal',
    )
  } finally {
    await browser?.close()
    lab?.close()
    rmSync(root, { recursive: true, force: true })
  }
}
