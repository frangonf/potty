import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from 'playwright-core'
import type { Manager } from '../packages/sidecar/src/types.ts'
import { exerciseTerminalGraphics } from './terminal-graphics-smoke.ts'
import { exerciseTerminalInput } from './terminal-input-smoke.ts'

// One ordinary gateway on a fresh two-slot project. Only the manager starts
// jobs. The browser exercises the controls that attach-only clients lack.
export async function exerciseControls(page: Page, manager: Manager) {
  assert(manager.cleanOnly && !manager.persistent)
  const input = page.getByLabel('Potty terminal input')
  const screen = page.locator('potty-terminal:not([hidden]) pre')
  const ready = () => page.locator('#end:enabled').waitFor()
  const command = async (text: string, marker: string | RegExp) => {
    await input.focus()
    await page.keyboard.insertText(text)
    await page.keyboard.press('Enter')
    await screen.filter({ hasText: marker }).waitFor({ state: 'attached' })
  }
  const end = async (name: string, confirm: boolean) => {
    await page.locator('#end').click()
    assert.equal(
      await page.locator('#question').innerText(),
      'End ' + name + '?',
    )
    assert(await page.locator('#value').isHidden())
    await page.locator(confirm ? '#ok' : '#cancel').click()
    await page.locator('#dialog').waitFor({ state: 'hidden' })
  }
  await ready()
  await screen.filter({ hasText: 'potty$' }).waitFor({ state: 'attached' })
  assert.equal(await page.locator('#mode').innerText(), 'Clean environment')
  await exerciseTerminalInput(page)
  await exerciseTerminalGraphics(page)
  const [first] = await manager.list()
  assert(first?.attached && first.pid)
  const marker = 'retained-' + first.pid
  await command('token=retained; echo "$token-$$"', marker)

  const search = page.getByLabel('Find on terminal screen')
  await page.locator('#find').click()
  await search.fill(marker)
  await search.press('Escape')
  assert(await search.isHidden())
  assert(await input.evaluate((el) => el === document.activeElement))

  // Select the first line. A silent read captures the entire input once,
  // including any leaked draft or duplicate commit, before printing its bytes.
  await command(
    String.raw`printf '\033[2J\033[HNOTE\n'; IFS= read -rs line; ` +
      String.raw`printf '\nBYTES=%s!\n' "$(printf %s "$line" | od -An -tx1 | tr -d ' \n')"`,
    /^NOTE\n/,
  )
  const box = await page.locator('potty-terminal canvas').boundingBox()
  const [cols, rows] = (await page.locator('#grid').innerText())
    .split(' × ')
    .map(Number)
  assert(box && cols && rows)
  const y = box.y + box.height / (2 * rows)
  await page.keyboard.down('Shift')
  await page.mouse.move(box.x + box.width / (2 * cols), y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.up()
  await page.keyboard.up('Shift')

  // All clipboard operations stay in this document. Dispatch an untrusted
  // shortcut so even a missing handler cannot invoke a native paste.
  const copied = await input.evaluate(async (el) => {
    const area = el as HTMLTextAreaElement
    let text = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          text = value
        },
        readText: async () => text,
      },
    })
    document.getElementById('copy')!.click()
    const data = new DataTransfer()
    area.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data }))
    area.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'v',
        ctrlKey: true,
        shiftKey: true,
        cancelable: true,
      }),
    )
    await Promise.resolve()
    const selection = data.getData('text/plain')
    data.setData('text/plain', ':')
    area.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data }))
    area.dispatchEvent(new CompositionEvent('compositionstart'))
    area.value = 'draft'
    area.dispatchEvent(new InputEvent('input', { isComposing: true }))
    area.value = '界'
    area.dispatchEvent(new CompositionEvent('compositionend', { data: '界' }))
    area.dispatchEvent(new InputEvent('input', { data: '界' }))
    return [text, selection]
  })
  assert.deepEqual(copied, ['NOTE', 'NOTE'])
  await page.keyboard.press('Enter')
  const bytes = Buffer.from('NOTE:界').toString('hex')
  await screen
    .filter({ hasText: 'BYTES=' + bytes + '!' })
    .waitFor({ state: 'attached' })

  const name = page.getByLabel('Session name')
  await page.locator('#rename').click()
  await name.fill('Discard this')
  await page.locator('#cancel').click()
  await page.locator('#rename').click()
  assert.equal(await name.inputValue(), first.name)
  await name.fill('  Review  ')
  await page.locator('#ok').click()
  await page.locator('#name').filter({ hasText: 'Review' }).waitFor()
  assert.equal(await page.title(), 'Review · Potty')

  await page.locator('#detach').click()
  const row = page.locator('#sessions button').filter({ hasText: 'Review' })
  const detached = row.filter({ hasText: 'Detached · ' + first.pid })
  await detached.waitFor()
  assert(await page.locator('#rename').isDisabled())
  assert.equal(await page.title(), 'Potty')
  await detached.click()
  await ready()
  await command('echo "back-$token-$$"', 'back-' + marker)
  const [resumed] = await manager.list()
  assert(
    resumed?.attached && resumed.id === first.id && resumed.pid === first.pid,
  )

  await page.locator('#new').click()
  await page.locator('#count').filter({ hasText: '2 / 2' }).waitFor()
  await detached.waitFor()
  await ready()
  assert(await page.locator('#new').isDisabled())
  const other = (await manager.list()).find((s) => s.id !== first.id)
  assert(other?.attached && other.pid && other.pid !== first.pid)
  await end(other.name, false)
  await command('echo alive-$$', 'alive-' + other.pid)
  await end(other.name, true)
  await page.locator('#count').filter({ hasText: '1 / 2' }).waitFor()
  assert(await page.locator('#new').isEnabled())
  await detached.click()
  await ready()
  await command('echo "again-$token-$$"', 'again-' + marker)

  for (const [job, code] of [
    ['Build', 0],
    ['Checks', 9],
  ] as const) {
    const task = await manager.open(
      () => {},
      undefined,
      { mode: 'clean' },
      {
        name: job,
        argv: ['/bin/sh', '-c', 'exit ' + code],
      },
    )
    await Promise.race([
      task.closed,
      delay(8000, undefined, { ref: false }).then(() => {
        throw Error('Job still running')
      }),
    ])
  }
  const jobs = page.locator('#jobs > div')
  await jobs.filter({ hasText: 'Checks' }).waitFor()
  assert.match(await jobs.nth(0).innerText(), /^Checks\s*Exit 9 · \d+\.\ds$/)
  assert.match(await jobs.nth(1).innerText(), /^Build\s*Done · \d+\.\ds$/)
  await end('Review', true)
  await page.locator('#count').filter({ hasText: '0 / 2' }).waitFor()
  assert.deepEqual(await manager.list(), [])
}
