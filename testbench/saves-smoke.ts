import assert from 'node:assert/strict'
import type { Page } from 'playwright-core'

// Use only the workspace smoke test's private origin and browser context.
export async function testSaves(page: Page) {
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog', { name: 'Browser workspaces' })
  const status = (text: string) =>
    dialog.getByRole('status').filter({ hasText: text }).waitFor()
  const input = async (command: string, marker: string) => {
    await page.locator('main textarea').focus()
    await page.keyboard.type(command, { delay: 5 })
    await page.keyboard.press('Enter')
    await page
      .locator('pre')
      .filter({ hasText: marker })
      .waitFor({ state: 'attached' })
  }
  const open = () => button('Workspaces…').click()
  const choose = async (name: string) => {
    await dialog.getByLabel('Saved workspace').selectOption({ label: name })
    await button('Restore').waitFor()
  }
  const restore = async (name: string) => {
    await open()
    await choose(name)
    await button('Restore').click()
    await button('Replace guest').click()
    await dialog.waitFor({ state: 'hidden', timeout: 60000 })
    await page
      .locator('pre')
      .filter({ hasText: 'potty$' })
      .waitFor({ state: 'attached' })
  }
  const save = async () => {
    await button('Review files').click()
    await button('Save workspace').click()
  }
  await input(
    "cd /work && echo original > note && printf 'a\\000\\377' > raw.bin && echo omit > private && echo OK-$((1+2))",
    'OK-3',
  )
  await open()
  await dialog.getByLabel('Workspace name').fill('Alpha')
  const paths = dialog.getByLabel('Files in /work')
  await paths.fill('../private')
  await button('Review files').click()
  await status('relative')
  assert.equal(await button('Save workspace').count(), 0)
  await paths.fill('note, raw.bin')
  await save()
  await status('Saved Alpha · revision 1')
  // A failed replacement must leave the original shell and its unsaved file alive.
  await choose('Alpha')
  await page.route(
    '**/potty/unkernel.wasm',
    (route) => route.fulfill({ status: 200, body: 'invalid' }),
    { times: 1 },
  )
  await button('Restore').click()
  await button('Replace guest').click()
  await status('digest mismatch')
  await button('Done').click()
  await input('echo PRESERVED-$(cat /work/private)', 'PRESERVED-omit')
  for (let revision = 2; revision <= 4; revision++) {
    await page.reload()
    await restore('Alpha')
    await input(
      'cd /work && test ! -e private && echo CHECK-$(cat note)',
      'CHECK-original',
    )
    await open()
    await save()
    await status('Saved Alpha · revision ' + revision)
  }

  // Fail one write before commit and one after a successful put request.
  await button('Done').click()
  await input('echo unsaved > /work/note && echo OK-$((5+6))', 'OK-11')
  await open()
  for (const quota of [true, false]) {
    await page.evaluate((quota) => {
      const original = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args) {
        IDBObjectStore.prototype.put = original
        if (quota) throw new DOMException('Full', 'QuotaExceededError')
        const request = original.apply(this, args)
        request.addEventListener('success', () => this.transaction.abort())
        return request
      }
    }, quota)
    await save()
    await status(quota ? 'quota' : 'interrupted')
    await button('Done').click()
    await open()
  }

  // A second connection changes the saved revision before this tab commits.
  // Later corrupt only the original, after forking.
  async function changeRecord(corrupt: boolean) {
    return page.evaluate(async (corrupt) => {
      const open = indexedDB.open('potty-workspaces', 1)
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      try {
        const tx = db.transaction('projects', 'readwrite')
        const store = tx.objectStore('projects')
        const get = store.get('Alpha')
        get.onsuccess = () => {
          const record = get.result
          if (corrupt) record.files[1].bytes[0] ^= 1
          else record.revision++
          store.put(record, 'Alpha')
        }
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve()
          tx.onabort = () => reject(tx.error)
        })
        return Array.from(get.result.files[1].bytes)
      } finally {
        db.close()
      }
    }, corrupt)
  }
  assert.deepEqual(await changeRecord(false), [97, 0, 255])
  await save()
  await status('changed')
  await button('Done').click()
  await open()
  await choose('Alpha')
  await button('Fork').click()
  await dialog.getByLabel('Fork name').fill('Beta')
  await button('Create fork').click()
  await status('Saved Beta · revision 1')
  await page.reload()
  await restore('Beta')
  await input(
    'cd /work && echo CHECK-$(cat note) && echo forked > note',
    'CHECK-original',
  )
  await open()
  await save()
  await status('Saved Beta · revision 2')
  await page.reload()
  await restore('Alpha')
  await input('echo CHECK-$(cat /work/note)', 'CHECK-original')
  await changeRecord(true)
  await open()
  await dialog.getByLabel('Saved workspace').selectOption({ label: 'Alpha' })
  await status('damaged')
  assert.equal(await button('Restore').count(), 0)
  assert.equal(await button('Fork').count(), 0)
  await button('Delete').click()
  await button('Delete permanently').click()
  await status('Deleted Alpha')
  await page.reload()
  await restore('Beta')
  await input('echo CHECK-$(cat /work/note)', 'CHECK-forked')
  await page.reload()
  await page
    .locator('pre')
    .filter({ hasText: 'potty$' })
    .waitFor({ state: 'attached' })
  console.log(
    'Workspaces: three offline restores, binary files, independent fork, stale and failed writes, corruption and deletion passed',
  )
}
