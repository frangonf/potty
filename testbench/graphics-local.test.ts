import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  existsSync,
  linkSync,
  mkdirSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'
import type { Terminal } from '../packages/sidecar/src/types.ts'

const factory = await loadWasm()
const options = { cols: 80, rows: 24, scrollbackLimit: 50 }
function request(vt: Terminal, medium: string, path: string, extra = '') {
  const command =
    'a=T,i=9,s=1,v=1,C=1,t=' +
    medium +
    extra +
    ';' +
    Buffer.from(path).toString('base64')
  vt.feed(Buffer.from('\x1b_G' + command + '\x1b\\'))
  return Buffer.from(vt.readReplies()).toString()
}
const ok = '\x1b_Gi=9;OK\x1b\\',
  denied = '\x1b_Gi=9;EACCES\x1b\\'
const red = Buffer.from([255, 0, 0, 255])
const base = '/tmp/potty-images/'
const linux = { skip: process.platform !== 'linux' }

test(
  'private image mounts are local to one isolated PTY and unlink only one-shot media',
  linux,
  (t) => {
    const app = factory.createIsolatedTerminal(options)
    const other = factory.createIsolatedTerminal(options)
    const ordinary = factory.createTerminal(options)
    t.after(() => {
      ordinary.dispose()
      other.terminal.dispose()
      app.terminal.dispose()
    })
    const { files, sharedMemory, terminal: vt } = app
    const file = join(files, 'frame')
    writeFileSync(file, Buffer.concat([Buffer.of(0, 0), red]), { mode: 0o600 })
    for (const terminal of [ordinary, other.terminal]) {
      assert.equal(request(terminal, 'f', base + 'frame', ',O=2,S=4'), denied)
      assert.equal(request(terminal, 's', '/frame'), denied)
    }
    assert.equal(request(vt, 'f', base + 'frame', ',O=2,S=4'), ok)
    assert.ok(existsSync(file))
    assert.equal(
      vt.snapshot().graphics!.images[0]!.tiles[0]!.rgba,
      red.toString('base64'),
    )
    assert.equal(request(vt, 't', base + 'frame'), denied)
    assert.ok(existsSync(file))
    const folder = 'tty-graphics-protocol-1'
    mkdirSync(join(files, folder), { mode: 0o700 })
    const one = join(files, folder, 'blob')
    writeFileSync(one, red, { mode: 0o600 })
    assert.equal(request(vt, 't', base + folder + '/blob'), ok)
    assert.ok(!existsSync(one))
    // PixelGUI pools use larger capacity than the current raw surface.
    const pooled = join(sharedMemory, 'pooled')
    writeFileSync(pooled, red, { mode: 0o600 })
    truncateSync(pooled, 65536)
    assert.equal(request(vt, 's', '/pooled'), ok)
    assert.ok(!existsSync(pooled))
    const short = join(sharedMemory, 'short')
    writeFileSync(short, Buffer.of(1, 2), { mode: 0o600 })
    assert.equal(request(vt, 's', '/short'), denied)
    assert.ok(existsSync(short))
    const shm = join(sharedMemory, 'frame')
    writeFileSync(shm, red, { mode: 0o600 })
    assert.equal(request(vt, 's', '/frame', ',S=4'), ok)
    assert.ok(!existsSync(shm))
    assert.equal(request(vt, 's', '/frame'), denied)
    vt.dispose()
    assert.ok(!existsSync(files) && !existsSync(sharedMemory))
    assert.ok(existsSync(other.files))
  },
)

test(
  'absolute paths outside the exchange, link aliases, special names and oversized slices fail closed',
  linux,
  (t) => {
    const {
      files,
      sharedMemory,
      terminal: vt,
    } = factory.createIsolatedTerminal(options)
    t.after(() => vt.dispose())
    const victim = join(files, 'secret')
    writeFileSync(victim, red, { mode: 0o600 })
    symlinkSync(victim, join(sharedMemory, 'link'))
    symlinkSync(files, join(files, 'loop'))
    linkSync(victim, join(files, 'other'))
    const huge = join(files, 'huge')
    writeFileSync(huge, red, { mode: 0o600 })
    truncateSync(huge, 17 * 1024 * 1024)
    for (const name of [
      victim,
      base + 'loop/secret',
      base + 'secret',
      base + 'other',
      base + 'huge',
      base + '../files/secret',
      base + './secret',
      base + '//secret',
      base + '\x00',
      base + 'x'.repeat(800),
    ])
      assert.equal(request(vt, 'f', name), denied)
    for (const name of [
      '/link',
      '/..',
      '/../files/secret',
      '//link',
      '/a/b',
      'bad',
    ])
      assert.equal(request(vt, 's', name), denied)
    writeFileSync(join(sharedMemory, 'slice'), red, { mode: 0o600 })
    for (const extra of [',O=1,S=4', ',S=5', ',O=5', ',O=4294967295,S=1'])
      assert.equal(request(vt, 's', '/slice', extra), denied)
    assert.ok(existsSync(victim) && existsSync(join(sharedMemory, 'slice')))
    assert.equal(vt.snapshot().graphics, undefined)
  },
)
