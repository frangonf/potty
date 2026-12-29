import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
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
  // Match exact bytes from the running guest, including NUL, 0xff and
  // trailing newlines. The expected marker never appears in the typed input.
  const fixtures = {
    Alpha: {
      note: Buffer.from('original\n'),
      'raw.bin': Buffer.from([97, 0, 255]),
    },
    Beta: { note: Buffer.from('forked\n'), extra: Buffer.from('new\n') },
  }
  type Name = keyof typeof fixtures
  const verify = async (name: Name) => {
    const second = name === 'Alpha' ? 'raw.bin' : 'extra'
    const missing = name === 'Alpha' ? 'extra' : 'raw.bin'
    const expected = Object.values(fixtures[name]).map((b: Buffer) =>
      b.toString('base64'),
    )
    await input(
      `cd /work && test ! -e private && test ! -e ${missing} && echo DATA-$(busybox base64 note)-$(busybox base64 ${second})-END`,
      'DATA-' + expected.join('-') + '-END',
    )
  }
  // Inspect the committed IndexedDB payload independently of the app's
  // manifest. Count selected bytes separately from retained revision bytes.
  const inspect = async (name: Name) => {
    const record = await page.evaluate(async (key) => {
      const open = indexedDB.open('potty-workspaces', 1)
      type Snapshot = { files: { path: string; bytes: Uint8Array }[] }
      return new Promise<{
        files: [string, number[]][]
        retainedBytes: number
      }>((resolve, reject) => {
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const req = db
            .transaction('projects')
            .objectStore('projects')
            .get(key)
          db.close()
          req.onerror = () => reject(req.error)
          req.onsuccess = () => {
            const saved: (Snapshot & { history: Snapshot[] }) | undefined =
              req.result
            if (!saved) return reject(Error('Missing workspace'))
            resolve({
              files: saved.files.map((f) => [f.path, Array.from(f.bytes)]),
              retainedBytes: [saved, ...saved.history]
                .flatMap((s) => s.files)
                .reduce((n, f) => n + f.bytes.length, 0),
            })
          }
        }
      })
    }, name)
    const files = record.files.map(
      ([path, bytes]) => [path, Buffer.from(bytes)] as const,
    )
    assert.deepEqual(files, Object.entries(fixtures[name]))
    return {
      sha256: createHash('sha256')
        .update(JSON.stringify(record.files))
        .digest('hex'),
      bytes: files.reduce((total, [, b]) => total + b.length, 0),
      retainedBytes: record.retainedBytes,
    }
  }
  const timings: { restoreMs: number; saveMs: number }[] = []
  const open = () => button('Workspaces…').click()
  const choose = async (name: string) => {
    await dialog.getByLabel('Saved workspace').selectOption({ label: name })
    await button('Restore').waitFor()
  }
  const replaceGuest = async () => {
    await button('Restore').click()
    const started = performance.now()
    await button('Replace guest').click()
    await dialog.waitFor({ state: 'hidden', timeout: 60000 })
    await page
      .locator('pre')
      .filter({ hasText: 'potty$' })
      .waitFor({ state: 'attached' })
    return Math.round(performance.now() - started)
  }
  const restore = async (name: string) => {
    await open()
    await choose(name)
    return replaceGuest()
  }
  const fork = async (name: string) => {
    await button('Fork').click()
    await dialog.getByLabel('Fork name').fill(name)
    await button('Create fork').click()
    await status('Saved ' + name + ' · revision 1')
  }
  const save = async () => {
    await button('Review files').click()
    const started = performance.now()
    await button('Save workspace').click()
    return started
  }
  await input(
    "cd /work && echo original > note && printf 'a\\000\\377' > raw.bin && echo omit > private && echo OK-$((1+2))",
    'OK-3',
  )
  await open()
  await dialog.getByLabel('Workspace name').fill('Alpha')
  const revisions = dialog.getByLabel('Saved revision')
  const paths = dialog.getByLabel('Files in /work')
  await paths.fill('../private')
  await button('Review files').click()
  await status('relative')
  assert.equal(await button('Save workspace').count(), 0)
  await paths.fill('note, raw.bin')
  await save()
  await status('Saved Alpha · revision 1')
  // Simulate a workspace saved before revision history was introduced.
  await changeRecord('legacy')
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
    const restoreMs = await restore('Alpha')
    await verify('Alpha')
    await open()
    const started = await save()
    await status('Saved Alpha · revision ' + revision)
    timings.push({ restoreMs, saveMs: Math.round(performance.now() - started) })
    await inspect('Alpha')
  }
  const original = await inspect('Alpha')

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
  async function changeRecord(action: 'legacy' | 'stale' | 'corrupt') {
    return page.evaluate(async (action) => {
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
          if (action === 'legacy') {
            record.version = 1
            delete record.history
          } else if (action === 'corrupt') record.files[1].bytes[0] ^= 1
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
    }, action)
  }
  await button('Review files').click()
  await button('Save workspace').waitFor()
  assert.deepEqual(await changeRecord('stale'), [97, 0, 255])
  await button('Save workspace').click()
  await status('changed')
  await button('Done').click()
  await open()
  await choose('Alpha')
  // Only successful writes count. The first, legacy save remains available.
  assert.equal(await revisions.locator('option').count(), 4)
  await revisions.selectOption('1')
  await fork('Beta')
  await page.reload()
  await restore('Beta')
  await input(
    'cd /work && echo forked > note && echo new > extra && echo CHECK-$(cat note)',
    'CHECK-forked',
  )
  await open()
  await paths.fill('note, extra')
  await button('Review files').click()
  for (const label of ['Changed note', 'Added extra', 'Removed raw.bin'])
    await dialog.getByText(label, { exact: true }).waitFor()
  await dialog.getByText('Removed raw.bin', { exact: true }).click()
  await dialog.getByText('Binary or control characters · 3 bytes').waitFor()
  await button('Save workspace').click()
  await status('Saved Beta · revision 2')
  const forked = await inspect('Beta')
  assert.notEqual(original.sha256, forked.sha256)
  assert.deepEqual(await inspect('Alpha'), original)
  await choose('Beta')
  await dialog.getByText('Changed note', { exact: true }).click()
  await dialog
    .getByText(JSON.stringify('original\n'), { exact: true })
    .waitFor()
  await dialog.getByText(JSON.stringify('forked\n'), { exact: true }).waitFor()
  // An old revision restores in its own guest and cannot overwrite the latest.
  await revisions.selectOption('1')
  assert.equal(await button('Delete').count(), 0)
  await replaceGuest()
  await input(
    'test ! -e /work/extra && echo CHECK-$(cat /work/note)',
    'CHECK-original',
  )
  await open()
  await button('Review files').click()
  await status('new name')
  assert.equal(await button('Save workspace').count(), 0)
  await choose('Beta')
  await revisions.selectOption('1')
  await fork('Gamma')
  await page.reload()
  assert.deepEqual(await inspect('Alpha'), original)
  assert.deepEqual(await inspect('Beta'), forked)
  await restore('Alpha')
  await verify('Alpha')
  await changeRecord('corrupt')
  await open()
  await dialog.getByLabel('Saved workspace').selectOption({ label: 'Alpha' })
  await status('damaged')
  assert.equal(await button('Restore').count(), 0)
  assert.equal(await button('Fork').count(), 0)
  await revisions.selectOption('1')
  await button('Restore').waitFor()
  await revisions.selectOption('5')
  await button('Delete').click()
  await button('Delete permanently').click()
  await status('Deleted Alpha')
  await page.reload()
  assert.deepEqual(await inspect('Beta'), forked)
  await restore('Beta')
  await verify('Beta')
  await open()
  for (let revision = 3; revision <= 6; revision++) {
    await save()
    await status('Saved Beta · revision ' + revision)
  }
  await choose('Beta')
  assert.equal(await revisions.locator('option').count(), 5)
  assert.equal(
    await revisions.locator('option').last().getAttribute('value'),
    '2',
  )
  await button('Done').click()
  await restore('Gamma')
  await input('echo CHECK-$(cat /work/note)', 'CHECK-original')
  await page.reload()
  await page
    .locator('pre')
    .filter({ hasText: 'potty$' })
    .waitFor({ state: 'attached' })
  console.log(
    'Workspace measurements',
    JSON.stringify({
      revision: execFileSync('git', ['rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).trim(),
      chromium: page.context().browser()!.version(),
      timings,
      original,
      forked,
    }),
  )
  console.log(
    'Workspaces: offline restores, binary files, revision retention and diffs, historical fork, stale and failed writes, corruption and deletion passed',
  )
}
