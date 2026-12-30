import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import { generation } from './generation.ts'
import { CommandStream as Emitted } from '../dist/runtime/packages/session/command-stream.mjs'
import type { ShellReport } from '../packages/session/src/command-stream.ts'

const CommandStream =
  Emitted as unknown as typeof import('../packages/session/src/command-stream.ts').CommandStream
const token = 'ab'.repeat(16)
const prefix = '\x1e' + token + ':'
const start = (id = 1) => prefix + id + ':S\x1f'
function end(code = 0, cwd = '/tmp/αβ: 🚀', jobs = '', id = 1) {
  return (
    prefix +
    id +
    ':E:' +
    code +
    ':' +
    jobs +
    ':' +
    Buffer.from(cwd).toString('base64') +
    '\x1f'
  )
}
function reader(capture = true) {
  const starts: number[] = []
  const screen: Uint8Array[] = []
  const reports: ShellReport[] = []
  const stream = new CommandStream(token, (id) => starts.push(id))
  stream.begin(1, capture)
  return {
    stream,
    starts,
    reports,
    screen: () => Buffer.concat(screen),
    feed(value: string | Uint8Array) {
      const report = stream.feed(Buffer.from(value), (data) =>
        screen.push(data),
      )
      if (report) reports.push(report)
    },
  }
}

test('split records and arbitrary PTY bytes preserve the original display stream', () => {
  fc.assert(
    fc.property(
      fc.uint8Array({ maxLength: 200 }),
      fc.array(fc.integer({ min: 1, max: 32 }), {
        minLength: 1,
        maxLength: 30,
      }),
      fc.integer({ min: 0, max: 255 }),
      (bytes, sizes, exitCode) => {
        const r = reader(false)
        const input = Buffer.concat([
          Buffer.from(start()),
          bytes,
          Buffer.from(end(exitCode)),
        ])
        let offset = 0
        for (let i = 0; offset < input.length; i++) {
          const next = offset + sizes[i % sizes.length]!
          r.feed(input.subarray(offset, next))
          offset = next
        }
        assert.deepEqual(r.starts, [1])
        assert.deepEqual(r.reports, [
          {
            ordinal: 1,
            exitCode,
            cwd: '/tmp/αβ: 🚀',
            transcript: null,
            ambiguous: false,
          },
        ])
        assert.deepEqual(r.screen(), Buffer.from(bytes))
        assert.equal(r.stream.active, undefined)
      },
    ),
    generation(0x73646b, 256),
  )
})

test('streamed UTF-8, CRLF and an unterminated line yield opt-in text independent of screen contents', () => {
  const text = '🙂\r\nβ\tZ'
  const r = reader()
  for (const byte of Buffer.from(start() + text + end(7)))
    r.feed(Uint8Array.of(byte))
  assert.deepEqual(r.reports[0]?.transcript, {
    text: '🙂\nβ\tZ',
    truncated: false,
  })
  assert.equal(r.screen().toString(), text)
  r.stream.begin(2, false)
  r.feed(start(2) + 'private' + end(0, '/', '', 2))
  assert.equal(r.reports[1]?.transcript, null)
  r.stream.begin(3, true)
  r.feed(start(3) + end(0, '/', '', 3))
  assert.deepEqual(r.reports[2]?.transcript, { text: '', truncated: false })
})

test('truncation keeps a bounded tail with no partial Unicode scalar', () => {
  const r = reader()
  r.feed(start() + '🙂' + 'a'.repeat(65535) + end())
  assert.deepEqual(r.reports[0]?.transcript, {
    text: 'a'.repeat(65535),
    truncated: true,
  })
})

test('alternate screens, forged OSC 133, malformed UTF-8 and carriage returns invalidate plain text', () => {
  for (const bytes of [
    Buffer.from('\x1b[?1049hvi\x1b[?1049l'),
    Buffer.from('\x1b]133;D;0\x07'),
    Buffer.from('\x1eunrelated\x1f'),
    Buffer.from('\r'),
    Buffer.from([0xee]),
    Buffer.from([0xff]),
  ]) {
    const r = reader()
    r.feed(start())
    assert.equal(r.stream.active, 1)
    r.feed(bytes)
    assert.equal(r.reports.length, 0)
    r.feed(end(3))
    assert.equal(r.reports[0]?.exitCode, 3)
    assert.equal(r.reports[0]?.transcript, null)
    assert.deepEqual(r.screen(), bytes)
  }
})

test('background jobs and out-of-band writers disable attribution for this shell', () => {
  for (const jobs of ['', '765', '765\r\n889']) {
    const r = reader()
    if (!jobs) r.feed('unsolicited')
    r.feed(start() + 'text' + end(0, '/', jobs))
    assert.equal(r.reports[0]?.ambiguous, true)
    assert.equal(r.reports[0]?.transcript, null)
    r.feed('writer\r\n' + end())
    r.stream.begin(2, true)
    r.feed(end() + start(2) + 'other' + end(0, '/', '', 2))
    assert.equal(r.reports.length, 2)
    assert.equal(r.reports[1]?.transcript, null)
    assert.equal(r.reports[1]?.ambiguous, true)
    assert.equal(
      r.screen().toString(),
      (jobs ? '' : 'unsolicited') + 'textwriter\r\nother',
    )
  }
})

test('a trailing writer in the same PTY read invalidates capture without hiding its output', () => {
  const r = reader()
  r.feed(start() + 'foreground' + end() + 'late writer')
  assert.equal(r.screen().toString(), 'foregroundlate writer')
  assert.equal(r.reports[0]?.ambiguous, true)
  assert.equal(r.reports[0]?.transcript, null)
})

test('a prompt redraw before the next start leaves the first result intact and the next ambiguous', () => {
  const r = reader()
  r.feed(start() + 'first' + end())
  r.stream.begin(2, true)
  r.feed(end() + start(2) + 'second' + end(0, '/', '', 2))
  assert.deepEqual(r.starts, [1, 2])
  assert.equal(r.reports[0]?.transcript?.text, 'first')
  assert.equal(r.reports[1]?.ambiguous, true)
  assert.equal(r.reports[1]?.transcript, null)
})

test('command ordinals advance into double digits without accepting repeats or gaps', () => {
  const r = reader()
  for (let id = 1; id <= 10; id++) {
    if (id > 1) r.stream.begin(id, true)
    r.feed(start(id) + end(id, '/tmp', '', id))
    assert.equal(r.reports[id - 1]?.ordinal, id)
  }
  for (const id of [10, 12])
    assert.throws(() => r.stream.begin(id, true), /Invalid shell boundary/)
})

test('the decoded directory and unfinished record have separate size limits', () => {
  const cwd = '/' + 'a'.repeat(4095)
  const r = reader()
  r.feed(start() + end(0, cwd))
  assert.equal(r.reports[0]?.cwd, cwd)
  assert.throws(
    () => reader().feed(start() + end(0, cwd + 'b')),
    /Invalid shell boundary/,
  )

  const partial = reader()
  partial.feed(start() + prefix.padEnd(8192, 'x'))
  assert.equal(partial.reports.length, 0)
  assert.throws(() => partial.feed('x'), /Invalid shell boundary/)
})

test('a duplicate, mismatched, malformed or oversized boundary cannot report success', () => {
  for (const data of [
    start(2),
    start() + start(),
    end(),
    start() + end(256),
    start() + end(0, 'relative'),
    start() + end(0, '/tmp/\n'),
    start() + end(0, '/tmp/\x7f'),
    start() + end(0, '/tmp/\u009f'),
    start() + end(0, '/tmp', 'bad'),
    start() + end(0, '/', '', 2),
    start() + prefix + '1:E:0::!?\x1f',
    start() + prefix + 'x1:E:0::Lw==\x1f',
    start() + prefix + '1:E:0::Lw==!\x1f',
    start() + prefix + 'x'.repeat(8193),
  ]) {
    const r = reader()
    assert.throws(() => r.feed(data), /Invalid shell boundary/)
    assert.equal(r.reports.length, 0)
  }
  // The directory is valid base64 but contains invalid UTF-8.
  assert.throws(() => reader().feed(start() + prefix + '1:E:0::L/8=\x1f'))
  assert.throws(() => reader().stream.begin(2, true))
})
