import assert from 'node:assert/strict'
import type { Page } from 'playwright-core'

// Read the visible canvas after the first real prompt. Use the actual backing
// store to map client coordinates, including CSS transforms and fractional DPR.
export async function terminalGeometry(
  page: Page,
  selector = '.potty-terminal canvas',
) {
  return page.locator(selector).evaluate(async (node) => {
    await document.fonts.ready
    await new Promise(requestAnimationFrame)
    const canvas = node as HTMLCanvasElement
    const box = canvas.getBoundingClientRect()
    const ctx = canvas.getContext('2d')!
    const scale = window.devicePixelRatio
    const cellWidth = Math.round(ctx.measureText('M').width * scale)
    const cellHeight = Math.round(23 * scale) // default 16px font + 7px leading
    return {
      left: box.left,
      top: box.top,
      scale,
      scaleX: canvas.width / box.width,
      scaleY: canvas.height / box.height,
      cols: Math.floor(canvas.width / cellWidth),
      rows: Math.floor(canvas.height / cellHeight),
      cellWidth,
      cellHeight,
    }
  })
}

// Called only on a fresh synthetic clean shell or the offline SDK guest.
// Verify bytes read at the PTY, independent of the client and wire encoders.
export async function exerciseTerminalInput(page: Page) {
  const screen = page.locator('.potty-terminal pre')
  const input = page.getByLabel('Potty terminal input')
  await input.focus()
  const g = await terminalGeometry(page)
  const { left, top, scaleX, scaleY, cols, rows, cellWidth, cellHeight } = g
  const x = Math.ceil(left) + 2,
    y = Math.ceil(top) + 3
  const where = (i: number) =>
    Math.floor((x + i - left) * scaleX) + ';' + Math.floor((y - top) * scaleY)
  assert.ok(
    Math.floor((x + 1 - left) * scaleX) < cellWidth && where(0) !== where(1),
  )
  const extent = rows * cellHeight + ';' + cols * cellWidth
  const expected = [
    `\x1b[6;${cellHeight};${cellWidth}t\x1b[4;${extent}t`,
    `\x1b[48;${rows};${cols};${extent}t`,
    '\x1b[?997;1n\x1b]10;rgb:d8d8/e4e4/eded\x07\x1b]11;rgb:1111/1818/2020\x07',
    '\x1b[?999;1n\x1b[?999;2n\x1b[?999;1n',
    `\x1b[<35;${where(0)}M\x1b[<0;${where(0)}M`,
    `\x1b[<32;${where(1)}M\x1b[<0;${where(1)}m`,
    '\x1b[57441;2u\x1b[1;2:1D\x1b[1;2:2D\x1b[1;2:3D\x1b[57441;1:3u',
    '!',
  ].join('')
  const command = [
    'state=$(stty -g)',
    'stty raw -echo',
    "printf '\\033[2J\\033[H\\033[16t\\033[14t\\033[?2048h\\033[?996n\\033]10;?\\007\\033]11;?\\007\\033[?2033h\\033[?1003h\\033[?1006h\\033[?1016h\\033[>27uINPUT-%s' READY",
    `report=$(dd bs=1 count=${expected.length} 2>/dev/null | od -An -tx1 -v | tr -d ' \\n')`,
    'stty "$state"',
    `printf '\\033[<u\\033[?1016l\\033[?1006l\\033[?1003l\\033[?2033l\\033[?2048l\\nSEEN=%s!\\n' "$report"`,
  ].join('; ')
  await page.keyboard.insertText(command + '\n')
  await screen.filter({ hasText: 'INPUT-READY' }).waitFor({ state: 'attached' })
  await input.evaluate(async (field) => {
    const pane = field.parentElement!
    for (const display of ['none', '']) {
      pane.style.display = display
      await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
    }
  })
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 1, y)
  await page.mouse.up()
  await page.keyboard.down('Shift')
  await page.keyboard.down('ArrowLeft')
  await page.keyboard.down('ArrowLeft')
  await page.keyboard.up('ArrowLeft')
  await page.keyboard.up('Shift')
  // A trailing sentinel makes even a duplicated final release fail the check.
  await page.keyboard.insertText('!')
  await screen
    .filter({ hasText: /SEEN=[a-f0-9\s]*!/ })
    .waitFor({ state: 'attached' })
  const result = (await screen.textContent())?.match(/SEEN=([a-f0-9\s]*)!/)?.[1]
  assert.equal(
    Buffer.from((result || '').replace(/\s/g, ''), 'hex').toString(),
    expected,
  )
}
