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

test('feature queries ignore data and defaults without consuming an unfinished upload', (t) => {
  const { run, screen } = setup(t)
  const replies = run(
    apc('a=T,i=77,f=32,s=1,v=1,m=1,C=1;/wAA') +
      apc('a=q,i=81,e=T,t=d,U=0,C=0,N=2,f=32,c=0,x=0;!!!') +
      apc('a=q,i=82,e=f,t=s,o=z,f=24,X=2,r=1,N=1') +
      apc('a=q,i=83,e=T,t=f,o=z,f=100,x=1,s=100,U=1,C=1') +
      apc('a=q,i=84,e=p,f=100,N=1,x=2,U=1') +
      apc('a=q,i=85,e=b') +
      apc('a=q,i=86,e=T,U=1,q=1') +
      apc('a=q,i=87,e=T,f=24,s=3,v=2,o=z,U=1,C=0,z=-2,m=1') +
      apc('a=q,i=88,e=p,p=4,c=2,X=0,H=-1') +
      apc('m=0;/w==') +
      '\x1b[c',
    [2, 1, 7, 5],
  )
  assert.equal(
    replies,
    [
      'i=81,e=T;OK',
      'i=82,e=f,o=z,f=24,r=1,N=1;OK',
      'i=83,e=T,o=z,f=100,x=1,s=100,U=1,C=1;OK',
      'i=84,e=p,x=2,U=1;OK',
      'i=85;OK',
      'i=87,e=T,f=24,s=3,v=2,o=z,U=1,z=-2;OK',
      'i=88,e=p,p=4,c=2;OK',
      'i=77;OK',
    ]
      .map(apc)
      .join('') + '\x1b[?62;22c',
  )
  assert.equal(screen().graphics!.images[0]!.tiles[0]!.rgba, red)
})

test('tracked graphics move with wrapped text, scrollback and history eviction', (t) => {
  const { vt, run, screen } = setup(t)
  const placed = () => screen().graphics?.placements.map(({ x, y }) => [x, y])
  run('>'.repeat(44) + put(7) + 'X\r\n')
  assert.deepEqual(placed(), [[44, 0]])
  vt.resize(30, 24, { width: 10, height: 20 })
  assert.deepEqual(placed(), [[14, 1]])
  assert.equal(screen().visibleLines[1]!.text.indexOf('X'), 14)
  vt.resize(80, 24, { width: 9, height: 18 })
  assert.deepEqual(placed(), [[44, 0]])
  run('\n'.repeat(25))
  assert.equal(placed(), undefined)
  vt.scroll(-5)
  assert.deepEqual(placed(), [[44, 0]])
  vt.bottom()
  assert.equal(placed(), undefined)
  run('a\r\n'.repeat(8000))
  vt.scroll(-50000)
  assert.equal(placed(), undefined)
  vt.bottom()
  assert.equal(run(apc('a=p,i=7,C=1')), apc('i=7;OK'))
  assert.deepEqual(placed(), [[0, 23]])
})

test('a remote program cannot use OSC clipboard reads, writes or graphics to obtain a clipboard', (t) => {
  const { run, screen } = setup(t)
  const data = 'Zml4dHVyZS1wcml2YXRl'
  assert.equal(
    run(
      '\x1b]52;c;' +
        data +
        '\x07' +
        '\x1b]52;c;?\x1b\\' +
        '\x1b]5522;type=write;' +
        data +
        '\x1b\\' +
        '\x1b]5522;type=read\x1b\\' +
        apc('a=q,i=4,s=1,v=1;' + red) +
        '\x1b[c',
      [1],
    ),
    '\x1b]5522;type=read:status=EPERM\x1b\\' + apc('i=4;OK') + '\x1b[?62;22c',
  )
  assert.ok(!JSON.stringify(screen()).includes(data))
})

test('a still picture with a gap cannot schedule empty repaints', (t) => {
  const { vt, run, screen } = setup(t)
  run(put(7) + apc('a=a,i=7,r=1,z=30,s=3'))
  assert.ok(screen().graphics)
  assert.equal(vt.nextFrame!(), undefined)
  run(apc('a=f,i=7,s=1,v=1,z=20;' + blue))
  assert.ok(screen().graphics)
  assert.ok(vt.nextFrame!()! > 0)
  run(apc('a=d,d=f,i=7,r=2'))
  assert.ok(screen().graphics)
  assert.equal(vt.nextFrame!(), undefined)
})

test('equivalent DEC mode encodings never carry uploads or alternate images across apps', (t) => {
  const { run, screen } = setup(t)
  const start = apc('a=T,i=7,f=32,s=1,v=1,m=1,C=1;/wAA')
  const tail = apc('m=0;/w==')
  for (const mode of [
    '01049',
    '1049\x00',
    '0'.repeat(120) + '1049',
    '104\x079',
  ]) {
    run(start + '\x1b[?' + mode + 'h' + tail, [1])
    assert.equal(screen().graphics, undefined)
    run(put(8) + start + '\x1b[?' + mode + 'l' + tail, [3, 1])
    assert.equal(screen().graphics, undefined)
    run('\x1b[?1049h')
    assert.equal(screen().graphics, undefined)
    run('\x1b[?1049l')
  }
  run(put(2) + '\x1b[002J')
  assert.equal(screen().graphics, undefined)
})

test('unallocated animation ordinals append one frame and deleting a missing one is inert', (t) => {
  const { run, screen } = setup(t)
  run(put(13))
  run(apc('a=d,i=13,d=F,r=99'))
  const current = () => screen().graphics?.images[0]?.tiles[0]?.rgba
  assert.equal(current(), red)
  assert.equal(run(apc('a=f,i=13,s=1,v=1,r=8;' + blue)), apc('i=13,r=2;OK'))
  assert.equal(current(), red)
  run(apc('a=a,i=13,c=2'))
  assert.equal(current(), blue)
  assert.equal(run(apc('a=f,i=13,s=1,v=1,r=2;' + red)), apc('i=13,r=2;OK'))
  assert.equal(current(), red)
  run(apc('a=d,d=F,i=13,r=1'))
  assert.equal(current(), red)
  run(apc('a=d,d=F,i=13,r=1'))
  assert.equal(current(), undefined)
})

test('tmux can restore the terminal between PixelGUI image fragments', (t) => {
  const { run, screen } = setup(t)
  // tmux restores G0, attributes, cursor, mouse modes and margins after
  // each passthrough. The following placeholder uses a palette index.
  const restore =
    '\x1b(B\x1b[m\x1b[?12l\x1b[?25h\x1b[?1006l\x1b[?1000l\x1b[?1002l' +
    '\x1b[?1003l\x1b[1;1H\x1b[1;24r\x1b[?1006h\x1b[?1000h\x1b[?1002h\x1b[?1003h'
  const first = apc('a=T,i=74,U=1,c=1,r=1,f=32,s=1,v=1,m=1;/wAA')
  const end = apc('m=0;/w==')
  const cell = '\x1b[3;4H\x1b[38;5;74m\u{10eeee}\u0305\u0305\x1b[m'
  for (const widths of [[1], [3, 5, 2], [4096]]) {
    assert.equal(run(first + restore + end + cell, widths), apc('i=74;OK'))
    const graphics = screen().graphics!
    assert.equal(graphics.images[0]!.tiles[0]!.rgba, red)
    assert.deepEqual(
      graphics.placements.map((p) => [p.id, p.x, p.y, p.width, p.height]),
      [[74, 3, 2.25, 1, 0.5]],
    )
    run('\x1bc')
    assert.equal(screen().graphics, undefined)
    for (const stop of ['$ ', '\x1bc', '\x1b[?1049h\x1b[?1049l']) {
      run(first + restore + stop + end + cell, widths)
      assert.equal(screen().graphics, undefined)
      run('\x1bc')
    }
  }
})

test('an abandoned quiet upload cannot swallow another program or move past a prompt', (t) => {
  const { run, screen } = setup(t)
  const start = apc('a=T,i=7,f=32,s=1,v=1,m=1,C=1,q=2;/wAA')
  const tail = apc('m=0;/w==')
  const query = apc('a=q,i=42,f=24,s=1,v=1;AAAA') + '\x1b[c'
  for (const prompt of ['', '$ ', '🐚']) {
    assert.equal(
      run(start + prompt + query, [1]),
      apc('i=42;OK') + '\x1b[?62;22c',
    )
    assert.equal(screen().graphics, undefined)
  }
  run(start + '$ ' + tail, [5, 1])
  assert.equal(screen().graphics, undefined)
  // Cursor movement during an upload is allowed, and the final chunk anchors.
  run(start + '\x1b[8;13H' + tail, [2, 6])
  assert.deepEqual(
    screen().graphics!.placements.map((p) => [p.id, p.x, p.y]),
    [[7, 12, 7]],
  )
  assert.equal(run(start + put(10, blue), [1, 8]), apc('i=10,p=1;OK'))
  assert.deepEqual(
    screen()
      .graphics!.images.map((i) => i.id)
      .sort((a, b) => a - b),
    [7, 10],
  )
})

test('unnamed placements stay private when applications reuse numeric identifiers', (t) => {
  const { run, screen } = setup(t)
  const display = (i: number) => apc('a=p,i=' + i + ',C=1')
  run(apc('a=t,s=1,v=1;' + red))
  assert.equal(run(display(1)), apc('i=1;ENOENT'))
  run(apc('a=T,s=1,v=1,C=1;' + red))
  const internal = screen().graphics!.images[0]!.id
  assert.equal(run(display(internal)), apc('i=' + internal + ';ENOENT'))
  run(apc('a=d,d=I,i=' + internal))
  assert.equal(screen().graphics!.placements.length, 1)
  run('\x1b[2;3H' + put(internal, blue))
  assert.equal(screen().graphics!.placements.length, 2)
  assert.deepEqual(
    screen()
      .graphics!.images.map((i) => i.tiles[0]!.rgba)
      .sort(),
    [red, blue].sort(),
  )
  run(apc('a=d,d=N') + apc('a=d,d=N,i=906'))
  assert.equal(screen().graphics!.placements.length, 2)
  run(apc('a=d,d=I,i=' + internal))
  assert.deepEqual(
    screen().graphics!.images.map((i) => i.tiles[0]!.rgba),
    [red],
  )
  run('\x1b[2J')
  assert.equal(screen().graphics, undefined)
})

test('an image number is an alias for the newest assignment and never aliases an anonymous image', (t) => {
  const { run, screen } = setup(t)
  const assign = (color: string) => {
    const reply = run(apc('a=t,I=42,s=1,v=1;' + color))
    assert.match(reply, /\x1b_Gi=\d+,I=42;OK\x1b\\/)
    return Number(reply.match(/i=(\d+)/)![1])
  }
  const first = assign(red)
  const second = assign(blue)
  assert.notEqual(first, second)
  run(apc('a=p,I=42,C=1'))
  assert.equal(screen().graphics!.images[0]!.id, second)
  run(apc('a=d,d=N,I=42'))
  assert.equal(screen().graphics, undefined)
  run(apc('a=p,I=42,C=1'))
  assert.equal(screen().graphics!.images[0]!.id, first)
  assert.equal(
    run(apc('a=p,i=' + second + ',C=1')),
    apc('i=' + second + ';ENOENT'),
  )
})
