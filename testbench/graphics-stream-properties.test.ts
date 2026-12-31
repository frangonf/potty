import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import { GraphicsStream } from '../dist/runtime/packages/sidecar/graphics-stream.mjs'
import { generation } from './generation.ts'
import { chunks, sizes } from './stream-chunks.ts'

const raw = (s: string) => Buffer.from(s)
const apc = (s: string) => '\x1b_G' + s + '\x1b\\'
const q = 'i=4207,a=q,t=d,f=24,s=1,v=1;AAAA'
const graphic = (s: string, overflow = false) => ['G', s, overflow].join('/')

function run(parts: Iterable<Uint8Array>) {
  const events: string[] = []
  const bytes: Buffer[] = []
  let written = 0
  const observer = new GraphicsStream({
    write(part: Uint8Array) {
      assert.ok(part.length > 0, 'no empty VT writes')
      written += part.length
      bytes.push(Buffer.from(part))
    },
    command: (text: string, overflow: boolean) =>
      events.push(written + '/' + graphic(text, overflow)),
    control: (cmd: string) => events.push(written + '/' + cmd),
    cancel: () => events.push('cancel'),
    plain() {},
  })
  for (const part of parts) observer.push(part)
  return { bytes: Buffer.concat(bytes), events }
}

// Mark each effect at the last byte the VT must have received. Cancellation
// discards a pending fragment and has no VT-dependent side effect.
function check(...steps: [string, string?][]) {
  const expected: string[] = []
  let length = 0
  for (const [part, event] of steps) {
    length += Buffer.byteLength(part)
    if (event) expected.push(event === 'cancel' ? event : length + '/' + event)
  }
  const bytes = raw(steps.map(([part]) => part).join(''))
  for (const pieces of [
    [bytes],
    chunks(bytes, [1]),
    chunks(bytes, [9, 2, 5]),
  ]) {
    const result = run(pieces)
    assert.ok(
      result.bytes.equals(bytes),
      'the VT must receive every input byte in order',
    )
    assert.deepEqual(result.events, expected)
  }
}

test('complete APC runs between exact VT writes, including split ST and the DA1 fence', () => {
  const text = '\x1b7' + apc(q) + '\x1b[c'
  const expected = {
    bytes: raw(text),
    events: [text.length - 3 + '/' + graphic(q)],
  }
  for (let i = 0; i < text.length; i++)
    assert.deepEqual(run([raw(text.slice(0, i)), raw(text.slice(i))]), expected)
})

test('ordinary text, bare G, unknown escapes and incomplete APCs do not trigger commands', () => {
  check(
    ['c[2J_Gbad\x1b\\'],
    ['\x1b7c\x1bGbad\x1b\\'],
    ['\x1b' + apc(q), graphic(q)],
    ['c\x1b_G' + q + '\x1b'],
  )
})

test('OSC alone accepts BEL, while DCS, SOS, PM and unknown APC hide embedded commands', () => {
  for (const open of ['P', 'X', '^', '_x', '_]'])
    check(
      ['\x1b' + open + '\\\x07\x1b[2J\x1bc' + apc(q)],
      ['c' + apc(q), graphic(q)],
    )
  check(
    ['\x1b]2;title\x07'],
    [apc(q), graphic(q)],
    ['\x1b]2;' + apc(q)],
    ['\x1bPtmux;\x1b\x1b_Ga=T\x1b\x1b\\\x1b[2J' + apc(q)],
    ['\x1bc', 'reset'],
  )
})

test('CAN and SUB terminate strings and cancel only active graphics, even halfway through ST', () => {
  for (const stop of ['\x18', '\x1a']) {
    for (const prefix of ['\x1b_Ga=T', '\x1b_Ga=T\x1b'])
      check([prefix + stop, 'cancel'], ['c\x1b\\'], [apc(q), graphic(q)])
    for (const prefix of ['\x1b', '\x1b_', '\x1b[?47', '\x1b]2;', '\x1bP'])
      check([prefix + stop + 'c'], [apc(q), graphic(q)])
  }
})

test('a malformed terminator aborts the partial image and begins the next escape', () => {
  const partial = '\x1b_Ga=T,m=1;AAAA'
  check(
    [partial, 'cancel'],
    ['\x1b[2J', '2J'],
    [partial, 'cancel'],
    [apc(q), graphic(q)],
    ['\x1b[c'],
  )
})

test('lifecycle events follow their VT writes and precede the next query', () => {
  const max = '?' + '1;'.repeat(29) + '2026h'
  for (const mode of [
    'J',
    '0J',
    '2J',
    '3J',
    '?47h',
    '?1047l',
    '?1049h',
    '?1049l',
    '?25;2026;1004l',
    max,
  ])
    check(['π\x1b[' + mode, mode], ['c' + apc(q), graphic(q)])
  check(
    ['\x1b[1J\x1b[22J\x1b[?1004h\x1b[?1' + max.slice(1)],
    ['\x1bc', 'reset'],
    [apc(q), graphic(q)],
  )
})

test('an oversized APC keeps only the bounded prefix and never contaminates its successor', () => {
  const limit = 'i=4;' + 'A'.repeat(4604)
  check(
    [apc(limit), graphic(limit)],
    [apc(limit + 'B'), graphic(limit, true)],
    [apc(limit + 'A'.repeat(8192)), graphic(limit, true)],
    [apc('\ufeff' + q), graphic('\ufeff' + q)],
    [apc(q), graphic(q)],
  )
})

test('arbitrary fragmentation is invisible to the graphics observer and the original byte stream', () =>
  fc.assert(
    fc.property(
      fc.array(
        fc.oneof(
          fc.uint8Array({ maxLength: 40 }),
          fc.constantFrom(
            raw(apc(q)),
            raw('\x1b[?1049h'),
            raw('\x1b]7;foo\x07'),
            raw('\x1b_Ga=T'),
            raw('\x1b\\'),
          ),
        ),
        { maxLength: 50 },
      ),
      sizes,
      (parts, widths) => {
        const bytes = Buffer.concat(parts)
        const result = run(chunks(bytes, widths))
        assert.deepEqual(result.bytes, bytes)
        assert.deepEqual(result, run([bytes]))
      },
    ),
    generation(0x67726170, 55),
  ))

test('CSI controls match numeric forms after ignored C0 bytes and padding', () => {
  check(
    ['\x1b[00\x002J', '2J'],
    ['\x1b[000J', '0J'],
    ['\x1b[?0' + '0'.repeat(90) + '1049h', '?1049h'],
    ['\x1b[?00047;00002026;10\x7f04l', '?47;2026;1004l'],
    ['\x1b[?10\x014\x1f9l', '?1049l'],
    ['\x1b[?0010409h\x1b[0020J\x1b[?08h\x1b[?00:47l'],
  )
})

test('cursor movement and G0 restoration preserve a fragment until ordinary text arrives', () => {
  for (const widths of [[1], [4, 2, 1], [4096]]) {
    let pending = false
    const results: boolean[] = []
    const observer = new GraphicsStream({
      write() {},
      control() {},
      plain() {
        pending = false
      },
      cancel() {
        pending = false
      },
      command(s: string) {
        if (s === 'end') results.push(pending)
        pending = s === 'begin'
      },
    })
    const preserves = ['', '\x1b[3;5H', '\x1b(B', '\x1b(0', '\x1b(B\x1b[m']
    const interrupts = [
      '$ ',
      '_',
      '\\',
      '\x1b[3;5H.',
      'π',
      '\x1b(B$',
      '\x1b(!',
      '\x1b)B',
    ]
    for (const text of [...preserves, ...interrupts]) {
      const bytes = raw(apc('begin') + text + apc('end'))
      for (const part of chunks(bytes, widths)) observer.push(part)
      assert.deepEqual(
        results.splice(0),
        [preserves.includes(text)],
        JSON.stringify({ text, widths }),
      )
    }
  }
})
