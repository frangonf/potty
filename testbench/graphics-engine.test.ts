import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { deflateSync } from 'node:zlib'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'
import wire from '../dist/runtime/packages/protocol/wire.cjs'
import type { CreateTerminal } from '../packages/sidecar/src/types.ts'
import { chunks } from './stream-chunks.ts'

const factory: CreateTerminal = (await loadWasm()).createTerminal
function setup(t: TestContext) {
  const vt = factory({ cols: 80, rows: 24, scrollbackLimit: 50 })
  t.after(() => vt.dispose())
  vt.resize(80, 24, { width: 9, height: 18 })
  const run = (text: string, widths = [text.length]) => {
    let replies = ''
    for (const part of chunks(Buffer.from(text), widths)) {
      vt.feed(part)
      replies += Buffer.from(vt.readReplies()).toString()
    }
    return replies
  }
  const screen = () => {
    const s = vt.snapshot()
    wire.validateSnapshot(s)
    return s
  }
  return { vt, run, screen }
}
const apc = (s: string) => '\x1b_G' + s + '\x1b\\'
const red = '/wAA/w==',
  blue = 'AAD//w=='
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAMAAAAoyzS7AAAAA1BMVEUAAACnej3aAAAACklEQVR42mNgAAAAAgAB5Sfe/AAAAABJRU5ErkJggg=='
const put = (id: number, color = red) =>
  apc('a=T,f=32,t=d,s=1,v=1,i=' + id + ',p=1,C=1,z=-1,c=4,r=2;' + color)
const pixels = (s: string) => [...Buffer.from(s, 'base64')]

test('PixelGUI sees OK before DA1 at every byte split, never a stored probe image', (t) => {
  const { run, screen } = setup(t)
  const text = '\x1b7' + apc('i=4207,a=q,t=d,f=24,s=1,v=1;AAAA') + '\x1b[c'
  for (let i = 1; i < text.length; i++)
    assert.equal(run(text, [i, text.length]), apc('i=4207;OK') + '\x1b[?62;22c')
  assert.equal(screen().graphics, undefined)
  assert.match(run(apc('i=4207,a=p')), /ENOENT/)
})

test('tg doctor gets ordered feature, PNG, frame edit and rect copy replies before its fence', (t) => {
  const { run, screen } = setup(t)
  const commands = [
    'a=q,i=99,e=T,f=100,N=1,U=1',
    'a=q,i=100,e=f,r=1,X=1',
    'a=q,i=101,f=100;' + png,
    'a=t,i=102,f=24,s=1,v=2,q=2;AAAAAAAA',
    'a=f,i=102,f=24,s=1,v=1,y=1,r=1,X=1;AAAA',
    'a=f,i=102,f=100,y=1,r=1,X=1;' + png,
    'a=f,i=102,f=24,s=1,v=1,c=1,q=2;AAAA',
    'a=c,i=102,r=1,c=2,y=1,w=1,h=1,C=1',
    'a=d,d=I,i=102,q=2',
  ]
  assert.equal(
    run(commands.map(apc).join('') + '\x1b[?6n\x1b[c', [1, 6, 9, 3]),
    [
      'i=99,e=T,f=100,N=1,U=1;OK',
      'i=100,e=f,r=1,X=1;OK',
      'i=101;OK',
      'i=102,r=1;OK',
      'i=102,r=1;OK',
      'i=102;OK',
    ]
      .map(apc)
      .join('') + '\x1b[?1;1;1R\x1b[?62;22c',
  )
  assert.equal(screen().graphics, undefined)
})

test('chunked zlib paints different pixels, keeps immutable old frames, and reuses untouched tiles', (t) => {
  const { run, screen } = setup(t)
  const raw = Buffer.alloc(256 * 4)
  const data = deflateSync(raw).toString('base64')
  const first = apc(
    'a=T,i=7,f=32,s=256,v=1,t=d,o=z,C=1,m=1;' + data.slice(0, 8),
  )
  assert.equal(run(first, [1]), '')
  assert.equal(screen().graphics, undefined)
  assert.equal(run(apc('m=0;' + data.slice(8)), [1]), apc('i=7;OK'))
  const before = screen().graphics!.images[0]!.tiles
  assert.equal(before.length, 2)
  assert.equal(
    run(apc('a=f,i=7,r=1,X=1,s=1,v=1,m=1;/wAA') + apc('a=f,m=0;/w==')),
    apc('i=7,r=1;OK'),
  )
  const after = screen().graphics!.images[0]!.tiles
  assert.equal(after[1], before[1])
  assert.notEqual(after[0]!.key, before[0]!.key)
  assert.deepEqual(pixels(before[0]!.rgba).slice(0, 4), [0, 0, 0, 0])
  assert.deepEqual(pixels(after[0]!.rgba).slice(0, 4), pixels(red))
  assert.match(run(apc('a=c,i=7,r=1,c=1,w=1,h=1')), /EINVAL/)
  assert.equal(run(apc('a=c,i=7,r=1,c=1,w=1,h=1,x=128,C=1')), apc('i=7;OK'))
  assert.deepEqual(
    pixels(screen().graphics!.images[0]!.tiles[1]!.rgba).slice(0, 4),
    pixels(red),
  )
})

test('crop, placement IDs, z-order, erasure, reset and separate screen identities', (t) => {
  const { run, screen } = setup(t)
  run('\x1b[3;6H' + put(9) + put(6) + apc('a=p,i=6,p=2,z=4,C=1'))
  assert.deepEqual(
    screen().graphics!.placements.map((p) => [p.id, p.x, p.y, p.z]),
    [
      [6, 5, 2, -1],
      [9, 5, 2, -1],
      [6, 5, 2, 4],
    ],
  )
  run(apc('a=d,d=i,i=6,p=2'))
  assert.equal(screen().graphics!.placements.length, 2)
  run('\x1b[?1049h')
  assert.equal(screen().graphics, undefined)
  run(put(9, blue))
  assert.equal(screen().graphics!.images[0]!.tiles[0]!.rgba, blue)
  run('\x1b[?1049l')
  assert.equal(
    screen().graphics!.images.find((i) => i.id === 9)!.tiles[0]!.rgba,
    red,
  )
  run('\x1b[2J')
  assert.equal(screen().graphics, undefined)
  assert.equal(run(apc('a=p,i=9,p=3,C=1')), apc('i=9,p=3;OK'))
  run('\x1bc')
  assert.match(run(apc('a=p,i=9')), /ENOENT/)
})

test('Unicode placeholders follow Ghostty cell positions and hide the private marker', (t) => {
  const { run, screen } = setup(t)
  const id = 0x1000005
  run(apc('a=T,i=' + id + ',f=24,s=2,v=1,U=1,c=2,r=1;AAABAAAC'))
  assert.equal(screen().graphics, undefined)
  run(
    '\x1b[3;4H\x1b[38;2;0;0;5m\u{10eeee}\u0305\u0305\u030d\u{10eeee}\x1b[0m',
    [1],
  )
  const s = screen()
  assert.equal(s.graphics!.images[0]!.id, id)
  assert.deepEqual(
    s.graphics!.placements.map((p) => [p.x, p.y, p.width, p.height]),
    [[3, 2.25, 2, 0.5]],
  )
  assert.ok(!JSON.stringify(s.visibleLines).includes('\u{10eeee}'))
  assert.ok(!s.cells.some((c) => c.text.includes('\u{10eeee}')))
  run('\x1b[3;1H\x1b[2K')
  assert.equal(screen().graphics, undefined)
})

test('denied transports, malformed data, chunk cancellation, error suppression and quota eviction', (t) => {
  const { run, screen } = setup(t)
  for (const medium of ['f', 't', 's']) {
    assert.match(
      run(apc('a=q,t=' + medium + ',i=4,f=24,s=1,v=1;L2E=')),
      /i=4;EACCES/,
    )
    assert.equal(run(apc('a=T,t=' + medium + ',i=4,q=2;L2E=')), '')
  }
  assert.equal(run(apc('a=t,i=6,s=1,v=1,q=1;' + red)), '')
  assert.match(run(apc('a=t,i=7,s=1,v=1,q=1;wrong!')), /EINVAL/)
  assert.match(run(apc('a=T,i=8,s=5000,v=5000;AAAA')), /EINVAL/)
  assert.equal(run(apc('a=t,i=8,s=2,v=1,m=1;AAAA') + '\x1b_Gm=0;AAA\x18'), '')
  assert.match(run(apc('a=p,i=8')), /ENOENT/)
  assert.equal(screen().graphics, undefined)
  for (let i = 10; i < 76; i++) run(apc('a=t,i=' + i + ',s=1,v=1;' + red))
  assert.match(run(apc('a=p,i=10')), /ENOENT/)
  assert.equal(run(apc('a=p,i=75,C=1')), apc('i=75;OK'))
})
