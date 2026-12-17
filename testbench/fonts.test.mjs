import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
const { listMonospaceFonts, automaticFont } = createRequire(import.meta.url)(
  '../dist/runtime/apps/obsidian/fonts.cjs',
)

// Proportional fonts measure 'i' and 'M' differently; monospace fonts do not.
function fakeWindow(families, { proportional = [], fail } = {}) {
  return {
    async queryLocalFonts() {
      if (fail) throw new DOMException('denied', 'SecurityError')
      return families.flatMap((family) => [
        { family, style: 'Regular' },
        { family, style: 'Bold' },
      ])
    },
    document: {
      createElement: () => ({
        getContext: () => ({
          font: '',
          measureText(text) {
            const family = /"([^"]+)"/.exec(this.font)[1]
            const narrow = proportional.includes(family) && text.startsWith('i')
            return { width: text.length * (narrow ? 4 : 10) }
          },
        }),
      }),
    },
  }
}

test('lists unique monospace families with Nerd Font Mono first and flags Nerd Fonts', async () => {
  const fonts = await listMonospaceFonts(
    fakeWindow(
      [
        'Menlo',
        'Helvetica',
        'FiraCode Nerd Font',
        'FiraCode Nerd Font Mono',
        'Apple Symbols',
        'CaskaydiaMono Nerd Font Mono',
        'Courier',
      ],
      { proportional: ['Helvetica', 'Apple Symbols'] },
    ),
  )
  assert.deepEqual(fonts, [
    { family: 'CaskaydiaMono Nerd Font Mono', nerd: true },
    { family: 'FiraCode Nerd Font Mono', nerd: true },
    { family: 'FiraCode Nerd Font', nerd: true },
    { family: 'Courier', nerd: false },
    { family: 'Menlo', nerd: false },
  ])
  assert.equal(automaticFont(fonts), 'CaskaydiaMono Nerd Font Mono')
  assert.equal(automaticFont([{ family: 'Menlo', nerd: false }]), '')
  assert.equal(automaticFont(null), '')
})

test('font listing reports unavailable instead of failing when the API is missing or denied', async () => {
  assert.equal(await listMonospaceFonts(undefined), null)
  assert.equal(await listMonospaceFonts({}), null)
  assert.equal(
    await listMonospaceFonts(fakeWindow(['Menlo'], { fail: true })),
    null,
  )
})
