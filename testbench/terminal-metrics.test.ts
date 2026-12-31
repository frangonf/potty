import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { ptyFixture } from './pty-fixture.ts'

const display = {
  type: 'resize',
  cols: 80,
  rows: 24,
  cellWidth: 11,
  cellHeight: 21,
} as const

async function session(t: TestContext) {
  const { provider, ptys } = ptyFixture(t)
  const { send } = await provider.open({}, () => {})
  const pty = ptys[0]!
  const sizes: unknown[] = []
  pty.resize = (...args) => sizes.push(args)
  const write = async (text: string) => {
    pty.emit(text)
    await setImmediate()
  }
  return { send, write, sizes, read: () => pty.writes.splice(0).join('') }
}

test('split startup queries return ordered DA1, XTVERSION, DECRQM, size and cursor reports', async (t) => {
  const { send, write, read } = await session(t)
  send(display)
  await write('\x1b[c\x1b[>q\x1b[?1016$')
  await write(
    'p\x1b[?2048$p\x1b[16t\x1b[14t\x1b[18t\x1b[?996n\x1b[3;4H\x1b[6n\x1b[?6n',
  )
  assert.equal(
    read(),
    '\x1b[?62;22c\x1bP>|libghostty\x1b\\\x1b[?1016;2$y\x1b[?2048;2$y' +
      '\x1b[6;21;11t\x1b[4;504;880t\x1b[8;24;80t\x1b[?997;1n\x1b[3;4R\x1b[?3;4;1R',
  )
  assert.equal(read(), '')
})

test('in-band resize and guest PTY use the same device pixels, including same-grid changes', async (t) => {
  const { send, write, read, sizes } = await session(t)
  await write('\x1b[?2048h')
  assert.equal(read(), '\x1b[48;24;80;0;0t')
  send(display)
  send(display)
  send({ ...display, cellHeight: 20 })
  send({ type: 'resize', cols: 90, rows: 25 })
  assert.deepEqual(sizes, [
    [80, 24, 880, 504],
    [80, 24, 880, 480],
    [90, 25, 990, 500],
  ])
  assert.equal(
    read(),
    '\x1b[48;24;80;504;880t\x1b[48;24;80;480;880t\x1b[48;25;90;500;990t',
  )
  await write('\x1b[?2048l')
  send({ ...display, cellWidth: 5 })
  assert.equal(read(), '')
})

test('pixel motion preserves each subcell, buttons and wheel, and SGR cell tracking still coalesces', async (t) => {
  const { send, write, read } = await session(t)
  send(display)
  await write('\x1b[?1003h\x1b[?1006h\x1b[?1016h')
  const move = {
    type: 'mouse',
    action: 'motion',
    button: 'none',
    mods: 0,
    x: 0,
    y: 0,
    pixelX: 0,
    pixelY: 0,
  } as const
  send(move)
  send({ ...move, pixelX: 10, pixelY: 20 })
  send({ ...move, x: 79, y: 23, pixelX: 879, pixelY: 503 })
  assert.equal(read(), '\x1b[<35;0;0M\x1b[<35;10;20M\x1b[<35;879;503M')
  const left = {
    ...move,
    button: 'left',
    mods: 6,
    pixelX: 7,
    pixelY: 9,
  } as const
  send({ ...left, action: 'press' })
  send({ ...left, action: 'release' })
  send({ ...left, action: 'press', button: 'up' })
  assert.equal(read(), '\x1b[<24;7;9M\x1b[<24;7;9m\x1b[<88;7;9M')
  // An old viewport cannot target another cell with inconsistent coordinates.
  send({ ...left, action: 'press', pixelX: 11 })
  send({ ...left, action: 'press', pixelY: 21 })
  assert.equal(read(), '')
  await write('\x1b[?1016l\x1b[?1006h')
  send({ ...move, x: 1, pixelX: 11 })
  send({ ...move, x: 1, pixelX: 15 })
  send({ ...move, x: 2, pixelX: 22 })
  assert.equal(read(), '\x1b[<35;2;1M\x1b[<35;3;1M')
  await write('\x1b[?1003l')
  send(move)
  assert.equal(read(), '')
})

test('theme and visibility changes only notify subscribed programs and do not resize a PTY', async (t) => {
  const { send, write, read, sizes } = await session(t)
  const paper = { ...display, foreground: '#212934', background: '#faf8f2' }
  const dark = { ...display, foreground: '#d8e4ed', background: '#111820' }
  send(display)
  await write('\x1b[?2048h\x1b[?2031h\x1b[?2033h')
  assert.equal(read(), '\x1b[48;24;80;504;880t\x1b[?999;1n')
  send({ ...paper, visible: false })
  send({ ...paper, visible: false })
  await write('\x1b[?996n\x1b[?998n\x1b]10;?\x1b\\\x1b]11;?\x07')
  assert.equal(
    read(),
    '\x1b[?997;2n\x1b[?999;2n\x1b[?997;2n\x1b[?999;2n' +
      '\x1b]10;rgb:2121/2929/3434\x1b\\\x1b]11;rgb:fafa/f8f8/f2f2\x07',
  )
  send({ ...dark, visible: true })
  assert.equal(read(), '\x1b[?997;1n\x1b[?999;1n')
  await write('\x1b[?2031l\x1b[?2033l')
  send({ ...paper, visible: false })
  assert.equal(read(), '')
  await write('\x1b[?2033h\x1b[?2033$p\x1b[?998n')
  assert.equal(read(), '\x1b[?999;2n\x1b[?2033;1$y\x1b[?999;2n')
  assert.deepEqual(sizes, [[80, 24, 880, 504]])
})

test('Kitty flags distinguish modified presses, repeats and releases and return to legacy input', async (t) => {
  const { send, write, read } = await session(t)
  await write('\x1b[>27u')
  const actions = ['press', 'repeat', 'release'] as const
  for (const action of actions)
    send({ type: 'key', code: 'KeyX', text: 'x', mods: 0, action })
  assert.equal(read(), '\x1b[120;;120u\x1b[120;1:2;120u\x1b[120;1:3u')
  for (const action of actions)
    send({ type: 'key', code: 'ArrowLeft', mods: 7, action })
  assert.equal(read(), '\x1b[1;8:1D\x1b[1;8:2D\x1b[1;8:3D')
  for (const [code, mods, point] of [
    ['ShiftLeft', 1, 57441],
    ['ControlLeft', 2, 57442],
    ['AltLeft', 4, 57443],
    ['ShiftRight', 1, 57447],
    ['ControlRight', 2, 57448],
    ['AltRight', 4, 57449],
  ] as const) {
    send({ type: 'key', code, action: 'press', mods })
    send({ type: 'key', code, action: 'release', mods: 0 })
    const prefix = '\x1b[' + point
    const modifier = mods === 1 ? 2 : mods === 2 ? 5 : 3
    assert.equal(read(), prefix + ';' + modifier + 'u' + prefix + ';1:3u')
  }
  await write('\x1b[<u')
  for (const action of actions)
    send({ type: 'key', code: 'KeyX', text: 'x', mods: 0, action })
  assert.equal(read(), 'xx')
})
