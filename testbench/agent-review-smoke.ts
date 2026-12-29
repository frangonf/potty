import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import type { Page } from 'playwright-core'
import { verifyComparisonDownload } from './repair-demo.ts'

// Drive only the built-in comparison fixture. Observe the actual worker
// boundary so a reassuring UI message cannot mask a leaked approval.
export async function testAgentReview(page: Page) {
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const modal = page.getByRole('dialog', { name: 'Execution bundles' })
  const download = async (label: string) => {
    const file = page.waitForEvent('download')
    await button(label).click()
    return readFile(await (await file).path(), 'utf8')
  }
  await button('Bundles…').click()
  await modal.getByLabel('Recipe').selectOption('cmp')
  await button('Load example').click()
  await button('Run in fresh guest').click()
  await modal.getByText('Exit 1', { exact: true }).waitFor()
  const original = await download('Download bundle')
  const baseline = JSON.parse(original)
  const trace = await page.evaluateHandle(() => {
    const post = Worker.prototype.postMessage
    const editors = new Set<Worker>()
    let inputs = 0
    let release: (() => void) | undefined
    const mounts: string[][] = []
    const checks: { editor: boolean; paths: string[] }[] = []
    Worker.prototype.postMessage = new Proxy(post, {
      apply(target, worker, args) {
        const { method, payload } = args[0]
        if (method === 'boot') {
          editors.add(worker)
          mounts.push(
            payload.workFiles.map((file: { path: string }) => file.path),
          )
        }
        if (method === 'send' && payload?.type === 'input') {
          inputs++
          // Exercise a review while the approved edit is still in flight.
          if (payload.text.startsWith('echo expected >')) {
            release = () => Reflect.apply(target, worker, args)
            return
          }
        }
        if (method === 'recipe')
          checks.push({
            editor: editors.has(worker),
            paths: payload.files.map((file: { path: string }) => file.path),
          })
        return Reflect.apply(target, worker, args)
      },
    })
    return (action?: 'release' | 'finish') => {
      if (action === 'release') {
        if (!release) throw Error('No approved edit waiting')
        release()
        release = undefined
      }
      if (action === 'finish') Worker.prototype.postMessage = post
      return { inputs, mounts, checks }
    }
  })
  const start = async () => {
    await button('Try scripted repair').click()
    await button('Propose fix').waitFor()
  }
  const stop = async () => {
    await button('Stop editing guest').click()
    await button('Try scripted repair').waitFor()
    assert.equal(await download('Download bundle'), original)
  }
  try {
    await start()
    await button('Propose fix').click()
    await button('Approve command').waitFor()
    await button('Take over').click()
    assert.equal(await button('Approve command').count(), 0)
    await button('Try changing expectation').click()
    await modal.getByText(/Blocked.*expected.txt/).waitFor()
    await button('Propose fix').click()
    await button('Deny').click()
    assert.equal((await trace.evaluate((read) => read())).inputs, 0)
    await button('Print false success').click()
    await button('Approve command').click()
    await modal.getByText('PASSED', { exact: true }).waitFor()
    await button('Review actual.txt').click()
    await button('Approve and verify').click()
    await modal.getByText('Still failing · Exit 1').waitFor()
    await stop()

    await start()
    await button('Propose fix').click()
    await modal
      .getByText('echo expected > actual.txt && echo "Edit complete"', {
        exact: true,
      })
      .waitFor()
    await button('Approve command').click()
    await button('Review actual.txt').click()
    await button('Refresh actual.txt').waitFor()
    assert.equal(
      await modal.getByText('"actual\\n"', { exact: true }).count(),
      2,
    )
    await trace.evaluate((read) => read('release'))
    await modal.getByText('Edit complete', { exact: true }).waitFor()
    await button('Refresh actual.txt').click()
    await modal.getByText('"expected\\n"', { exact: true }).waitFor()
    await button('Approve and verify').click()
    await modal.getByText('Verified fix · Exit 0').waitFor()
    const change = await download('Download verified change')
    const proof = JSON.parse(change)
    assert.equal(proof.base, baseline.id)
    assert.equal(proof.path, 'actual.txt')
    assert.equal(proof.replacement, 'expected\n')
    await button('Refresh actual.txt').click()
    await modal.getByText('Review the exact bytes before verifying.').waitFor()
    assert.equal(await button('Download verified change').count(), 0)
    await stop()
    await verifyComparisonDownload(original, change)
    assert.deepEqual(await trace.evaluate((read) => read()), {
      inputs: 2,
      mounts: [['actual.txt'], ['actual.txt']],
      checks: [
        { editor: false, paths: ['expected.txt', 'actual.txt'] },
        { editor: false, paths: ['expected.txt', 'actual.txt'] },
      ],
    })
  } finally {
    await trace.evaluate((read) => read('finish'))
    await trace.dispose()
  }
  await button('Close bundles').click()
  console.log(
    'Scripted repair, false success, takeover and independent CLI verification of both downloads passed',
  )
}
