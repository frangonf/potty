import assert from 'node:assert/strict'
import type { Page } from 'playwright-core'
import { terminalGeometry } from './terminal-input-smoke.ts'

// Same bytes through a real host PTY and the offline Linux guest. Wait at
// read boundaries so a slow delivery can coalesce output without racing us.
export async function exerciseTerminalGraphics(page: Page) {
  const canvas = page.locator('.potty-terminal canvas')
  const screen = page.locator('.potty-terminal pre')
  const { cellWidth, cellHeight } = await terminalGeometry(page)
  const apc = (header: string, bytes = '') =>
    '\\033_Gq=2,' + header + (bytes ? ';' + bytes : '') + '\\033\\134'
  const wait = '; IFS= read -r reply; '
  const print = (s: string) => "printf '" + s + "'"
  const start = '\\033[?2026h\\033[H',
    end = '\\033[?2026l'
  const command =
    'state=$(stty -g); stty -echo; ' +
    print(
      '\\033[?1049h\\033[?25l' +
        start +
        apc('a=T,i=1,s=2,v=1,c=4,r=1,C=1,z=-1', '/wAA/wD/AP8=') +
        '\\033[38;2;255;255;255m M\\033[0m\\033[3;1HIMAGE-%s' +
        end,
    ) +
    ' FIRST' +
    wait +
    print(
      start +
        apc('a=f,i=1,r=1,s=1,v=1,X=1', 'AAD//w==') +
        apc('a=c,i=1,r=1,c=1,x=1,w=1,h=1,C=1') +
        '\\033[3;1HIMAGE-%s' +
        end,
    ) +
    ' SECOND' +
    wait +
    print(start + apc('a=d,d=I,i=1') + '\\033[3;1HIMAGE-%s' + end) +
    ' GONE' +
    wait +
    'stty "$state"; ' +
    print('\\033[?25h\\033[?1049l\\nIMAGE-%s\\n') +
    ' RESTORED'
  await page.getByLabel('Potty terminal input').focus()
  await page.keyboard.insertText(command + '\n')
  const sample = async (marker: string) => {
    await screen
      .filter({ hasText: 'IMAGE-' + marker })
      .waitFor({ state: 'attached' })
    return canvas.evaluate(
      async (el, { cellWidth: w, cellHeight: h }) => {
        await new Promise(requestAnimationFrame)
        await new Promise(requestAnimationFrame)
        const context = (el as HTMLCanvasElement).getContext('2d')!
        const pixels = context.getImageData(0, 0, w * 4, h).data
        const rgb = (x: number, y: number) => {
          const i = (Math.floor(y) * 4 * w + Math.floor(x)) * 4
          return Array.from(pixels.slice(i, i + 3))
        }
        let text = false
        for (let x = w; x < 2 * w; x++)
          for (let y = 0; y < h; y++)
            if (rgb(x, y).every((c) => c > 200)) text = true
        return { left: rgb(w * 0.5, h / 2), right: rgb(w * 3.5, h / 2), text }
      },
      { cellWidth, cellHeight },
    )
  }
  assert.deepEqual(await sample('FIRST'), {
    left: [255, 0, 0],
    right: [0, 255, 0],
    text: true,
  })
  await page.keyboard.press('Enter')
  assert.deepEqual(await sample('SECOND'), {
    left: [0, 0, 255],
    right: [0, 0, 255],
    text: true,
  })
  await page.keyboard.press('Enter')
  assert.deepEqual(await sample('GONE'), {
    left: [17, 24, 32],
    right: [17, 24, 32],
    text: true,
  })
  await page.keyboard.press('Enter')
  await screen
    .filter({ hasText: 'IMAGE-RESTORED' })
    .waitFor({ state: 'attached' })
}
