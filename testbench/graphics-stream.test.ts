import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import { GraphicsStream } from '../dist/runtime/packages/sidecar/graphics-stream.mjs'
import { generation } from './generation.ts'
import { chunks, sizes } from './stream-chunks.ts'

const raw = (s: string) => Buffer.from(s)
const apc = (s: string) => '\x1b_G' + s + '\x1b\\'
const q = 'i=4207,a=q,t=d,f=24,s=1,v=1;AAAA'

function run(parts: Iterable<Uint8Array>) {
  const events: string[] = []
  const bytes: Buffer[] = []
  const observer = new GraphicsStream({
    write: (part: Uint8Array) => bytes.push(Buffer.from(part)),
    command: (text: string, overflow: boolean) =>
      events.push([Buffer.concat(bytes).length, text, overflow].join('/')),
    control: (cmd: string) => events.push(cmd),
    cancel: () => events.push('cancel'),
  })
  for (const part of parts) observer.push(part)
  return { bytes: Buffer.concat(bytes), events }
}

test('complete APC runs between exact VT writes, including split ST and the DA1 fence', () => {
  const text = '\x1b7' + apc(q) + '\x1b[c'
  const expected = {
    bytes: raw(text),
    events: [text.length - 3 + '/' + q + '/false'],
  }
  for (let i = 0; i < text.length; i++)
    assert.deepEqual(run([raw(text.slice(0, i)), raw(text.slice(i))]), expected)
})

test('opaque strings, cancellations, overflow and alternate-screen changes never confuse replies', () => {
  const data = raw(
    '\x1b]2;' +
      apc(q) +
      '\x07\x1bPtmux;\x1b' +
      apc(q) +
      '\x1b\\' +
      '\x1b_G' +
      q +
      '\x18\x1b_G' +
      q +
      '\x1a' +
      '\x1b[?1049h\x1b[2J\x1b[?1049l\x1bc' +
      apc('i=4;' + 'A'.repeat(10000)) +
      apc(q),
  )
  const result = run(Array.from(data, (x) => Uint8Array.of(x)))
  assert.deepEqual(result.bytes, data)
  assert.deepEqual(result.events.slice(0, -2), [
    'cancel',
    'cancel',
    '?1049h',
    '2J',
    '?1049l',
    'reset',
  ])
  assert.match(result.events.at(-2)!, /\/i=4;A+\/true$/)
  assert.ok(result.events.at(-2)!.length < 5000)
  assert.equal(result.events.at(-1), data.length + '/' + q + '/false')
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
