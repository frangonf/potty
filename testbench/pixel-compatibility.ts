// Optional Linux interoperability test. Only run already-built, trusted apps.
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { sshFixture } from './graphics-ssh.ts'
import { GraphicsStream } from '../dist/runtime/packages/sidecar/graphics-stream.mjs'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'
import wire from '../dist/runtime/packages/protocol/wire.cjs'
import type { Graphics } from '../packages/protocol/src/index.ts'
import type { Terminal } from '../packages/sidecar/src/types.ts'

type Sink = ConstructorParameters<
  typeof import('../packages/sidecar/src/graphics-stream.ts').GraphicsStream
>[0]
const {
  values: { build, 'ssh-fixture': fixture },
} = parseArgs({
  options: { build: { type: 'string' }, 'ssh-fixture': { type: 'string' } },
})
const ssh = sshFixture(fixture)
if (process.platform !== 'linux' || !build || !isAbsolute(build))
  throw Error('On Linux use --build /absolute/path/to/terminal-browser')
const root = realpathSync(build)
const pixel = 'pixel/packages/pixel'
const electron = pixel + '/electron/dist'
const native = 'pixel/packages/native/linux-' + process.arch
const hello = 'pixel/examples/hello'
const composed = 'pixel/examples/composed'
const pagePath = '/lab/input.html'
function source(name: string) {
  const path = join(root, name)
  if (realpathSync(path) !== path)
    throw Error('Refusing redirected build mount')
  return path
}
for (const file of [
  electron + '/pixel',
  native + '/pixel.node',
  pixel + '/dist/bin.js',
  'cli/dist/main.js',
])
  assert.ok(statSync(source(file)).isFile(), 'Missing upstream build')

const local = readFileSync(source(composed + '/dist/main.js'), 'utf8')
// Check the compiled left view's complete source, including the end of the
// literal. Network isolation comes from the separate namespace below.
assert.deepEqual(
  Array.from(
    local.matchAll(/\bref:\s*left,\s*src:\s*(["'])([^"']*)\1\s*,/g),
    (match) => match[2],
  ),
  ['file://' + pagePath],
  'Build composed with the local page in its left view',
)

// Keep only build inputs, preserving pnpm's relative workspace links.
const mounts = [
  'assets',
  'node_modules/.pnpm',
  'shared/migrations',
  electron,
  native,
  composed + '/page.html',
  ...[pixel, hello, composed, 'browser', 'cli', 'shared'].flatMap((pkg) =>
    ['package.json', 'dist', 'node_modules'].map((dir) => pkg + '/' + dir),
  ),
].flatMap((name) => ['--ro-bind', source(name), '/app/' + name])
const system = [
  '/usr',
  '/bin',
  '/lib',
  '/lib64',
  '/etc/fonts',
  '/etc/ld.so.cache',
  '/etc/os-release',
  '/var/cache/fontconfig',
  '/sys/devices/system/cpu',
  '/nix/store',
]
  .filter((path) => existsSync(path))
  .flatMap((path) => ['--ro-bind', path, path])

const { spawn } = createRequire(
  new URL('../packages/sidecar/package.json', import.meta.url),
)('@lydell/node-pty')
const engine = await loadWasm()
const colors = ['ed2679', '39de5d', '3a43e0', '14e6e2', 'eeb120']
const page = `<!doctype html><meta charset=utf-8>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>Offline input</title><body style="margin:0">
<script>
const colors = ${JSON.stringify(colors)};
let step = 0, width;
function paint() {document.body.style.background = "#" + colors[step++]}
paint();
onclick = () => {if (step === 1) paint()};
onkeydown = e => {if (step === 2 && e.key === 'k') paint()};
onkeyup = e => {if (step === 3 && e.key === 'k') {width = innerWidth; paint()}};
onresize = () => {if (step === 4 && width !== innerWidth) paint()};
</script>`

// Read the top opaque pixel at the event location, including cropped stripes.
function sample(
  { images, placements, tileSize }: Graphics,
  x: number,
  y: number,
) {
  for (const p of placements.toReversed()) {
    const u = (x - p.x) / p.width,
      v = (y - p.y) / p.height
    if (u < 0 || u >= 1 || v < 0 || v >= 1) continue
    const { width, tiles } = images.find((i) => i.id === p.id)!
    const px = Math.floor(p.sx + u * p.sw),
      py = Math.floor(p.sy + v * p.sh)
    const col = Math.floor(px / tileSize)
    const tile =
      tiles[Math.floor(py / tileSize) * Math.ceil(width / tileSize) + col]!
    const stride = Math.min(tileSize, width - col * tileSize)
    const at = ((py % tileSize) * stride + (px % tileSize)) * 4
    const bytes = Buffer.from(tile.rgba, 'base64')
    if (bytes[at + 3]) return bytes.toString('hex', at, at + 4)
  }
}

type Transport = 'inline' | 'shm' | 'file'
type Exchange = { files: string; sharedMemory: string }

function sandbox(name: string, mode: Transport, exchange?: Exchange) {
  if (ssh && exchange) throw Error('Private mounts require a local terminal')
  const tmp = '/tmp/potty-images'
  const env = {
    PATH: '/opt:/usr/bin:/bin',
    HOME: '/tmp',
    LANG: 'C.UTF-8',
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    XDG_RUNTIME_DIR: '/run/pixel',
    TMPDIR: exchange ? tmp : '/tmp',
    DO_NOT_TRACK: '1',
    TERMINAL_BROWSER_NO_TELEMETRY: '1',
    PIXEL_BROWSER_SANDBOX: '1',
    PIXEL_ELECTRON_APP: '/app/' + electron + '/pixel',
    ...(mode === 'file' && { TERMINAL_BROWSER_FRAMES: 'file' }),
  }

  const args = [
    '--unshare-all',
    '--die-with-parent',
    '--clearenv',
    ...system,
    ...mounts,
  ]
  args.push('--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp')
  args.push('--perms', '0700', '--dir', '/run/pixel')
  args.push('--ro-bind', process.execPath, '/opt/node')
  for (const file of ['passwd', 'group'])
    args.push('--ro-bind', join(cwd, file), '/etc/' + file)
  args.push('--ro-bind', join(cwd, 'input.html'), pagePath)
  if (exchange) {
    args.push('--bind', exchange.files, tmp)
    args.push('--bind', exchange.sharedMemory, '/dev/shm')
  } else args.push('--tmpfs', '/dev/shm')
  for (const [k, v] of Object.entries(env)) args.push('--setenv', k, v)
  // Pixel writes temporary files with the child's creation mask.
  args.push(
    ...(ssh?.mount ?? []),
    '--chdir',
    '/tmp',
    ...(ssh?.command ?? []),
    '/opt/node',
    '--import=data:text/javascript,process.umask(0o077)',
  )
  if (name === 'terminal-browser')
    args.push('/app/cli/dist/main.js', 'open', pagePath)
  else
    args.push(
      '/app/' + pixel + '/dist/bin.js',
      '/app/pixel/examples/' + name,
      '--',
      'file://' + pagePath,
    )
  return args
}

const initial = { cols: 80, rows: 24 }
const geometry = {
  cellWidth: 9,
  cellHeight: 18,
  screenWidth: 720,
  screenHeight: 432,
}

async function exercise(
  name: string,
  mode: Transport,
  vt: Terminal,
  args: string[],
) {
  const pty = spawn('/usr/bin/bwrap', args, {
    cwd,
    ...initial,
    encoding: null,
    env: { HOME: cwd, PATH: '/usr/bin:/bin' },
  })
  const done = Promise.withResolvers<boolean>()
  let active = true,
    dirty = false,
    bytes = 0,
    step = 0
  function stop() {
    if (!active) return
    active = false
    pty.kill('SIGKILL')
  }
  pty.onExit(({ exitCode, signal }: { exitCode: number; signal?: number }) => {
    done.resolve(active && exitCode === 0 && !signal)
    active = false
  })
  const timer = setTimeout(stop, 30_000)
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)

  // Inspect actual transfers separately from capability queries.
  const media = new Set<string>()
  const observer = new GraphicsStream({
    write() {},
    plain() {},
    control() {},
    cancel() {},
    command(body) {
      const header = body.split(';', 1)[0]!.split(',')
      if (header.some((field) => /^a=[tTf]$/.test(field)))
        media.add(header.find((field) => field.startsWith('t=')) ?? 't=d')
    },
  } satisfies Sink)
  function write(data: Uint8Array) {
    if (data.length) pty.write(data)
  }
  function resize(cols: number, rows: number) {
    const { cellWidth, cellHeight } = geometry
    vt.configure(
      { type: 'resize', cols, rows, cellWidth, cellHeight },
      (size) => pty.resize(cols, rows, size),
    )
    write(vt.readReplies())
  }
  const x = name === 'composed' ? 176 : 345,
    y = 243
  function click() {
    for (const action of ['motion', 'press', 'release'] as const) {
      const button = action === 'motion' ? 'none' : 'left'
      const input = {
        action,
        button,
        x,
        y,
        pixelX: x,
        pixelY: y,
        mods: 0,
      } as const
      write(vt.encodeMouse(input, { geometry }))
    }
  }
  function quit() {
    const code = name === 'terminal-browser' ? 'KeyQ' : 'KeyC'
    for (const action of ['press', 'release'] as const)
      write(vt.encodeKey(code, 2, '', action))
  }
  const actions = [
    click,
    () => write(vt.encodeKey('KeyK', 0, 'k', 'press')),
    () => write(vt.encodeKey('KeyK', 0, 'k', 'release')),
    () => resize(92, 26),
    quit,
  ]
  try {
    pty.onData((data: Buffer) => {
      if (!active) return
      try {
        bytes += data.length
        if (bytes > 4 * 1024 * 1024) return stop()
        observer.push(data)
        vt.feed(data)
        write(vt.readReplies())
        dirty = true
      } catch {
        stop()
      }
    })
    resize(initial.cols, initial.rows)
    while (active && step < actions.length) {
      await delay(20)
      if (!dirty || vt.held?.()) continue
      dirty = false
      const frame = vt.snapshot()
      wire.validateSnapshot(frame)
      if (!frame.graphics) continue
      const color = sample(
        frame.graphics,
        x / geometry.cellWidth,
        y / geometry.cellHeight,
      )
      if (color !== colors[step] + 'ff') continue
      assert.ok(frame.mouseTracking && frame.isAltScreen)
      if (step === 4) assert.ok(frame.cols === 92 && frame.rows === 26)
      await delay(100)
      if (active) actions[step++]!()
    }
    const ok = await done.promise
    assert.ok(
      ok && step === actions.length,
      `${name} / ${mode} failed after ${step} checks (${bytes} bytes)`,
    )
    const expected = { inline: 't=d', shm: 't=s', file: 't=f,t=t' }
    assert.ok(
      [...media].sort().join() === expected[mode],
      'Unexpected image transport',
    )
    const frame = vt.snapshot()
    wire.validateSnapshot(frame)
    assert.ok(
      !frame.graphics &&
        !frame.isAltScreen &&
        !frame.mouseTracking &&
        frame.cursorVisible &&
        !vt.held?.(),
    )
    assert.equal(
      Buffer.from(vt.encodeKey('KeyK', 0, 'k', 'press')).toString(),
      'k',
    )
    assert.equal(vt.encodeKey('KeyK', 0, 'k', 'release').length, 0)
    console.log({
      app: name,
      mode,
      ssh: !!ssh,
      checks: step,
      bytes,
      restored: true,
    })
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    clearTimeout(timer)
    stop()
    await done.promise
  }
}

const cwd = mkdtempSync('/tmp/potty-pixel-')
try {
  const uid = process.getuid!(),
    gid = process.getgid!()
  writeFileSync(
    join(cwd, 'passwd'),
    `pixel:x:${uid}:${gid}:Fixture:/tmp:/bin/sh\n`,
  )
  writeFileSync(join(cwd, 'group'), `pixel:x:${gid}:\n`)
  writeFileSync(join(cwd, 'input.html'), page)
  const modes: Transport[] = ssh ? ['inline'] : ['inline', 'shm', 'file']
  for (const name of ['hello', 'composed', 'terminal-browser']) {
    for (const mode of modes) {
      const options = { ...initial, scrollbackLimit: 50 }
      const exchange =
        mode === 'inline' ? undefined : engine.createIsolatedTerminal(options)
      const vt = exchange?.terminal ?? engine.createTerminal(options)
      try {
        await exercise(name, mode, vt, sandbox(name, mode, exchange))
      } finally {
        vt.dispose()
      }
    }
  }
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
