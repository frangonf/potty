import type { KernelHandle } from 'unkernel/web'
import { approved, viteLauncher } from './review-prepare.ts'
import { launchLogged, logFile } from './review-output.ts'
import type { RuntimeTarget } from './review-types.ts'

// The process waits on a private guest FIFO, so it consumes no polling CPU
// while idle. No project data exists when these imports run. Keep the Node
// entry as the real main module, including process.argv and import.meta.main.
const paths = { main: '/tmp/potty', vite: '/tmp/potty-vite' } as const
function preload(kind: keyof typeof paths) {
  const path = paths[kind]
  return [
    "import fs from 'node:fs'",
    kind === 'vite'
      ? "import '/opt/vite/node_modules/vite/dist/node/index.js'"
      : "import 'node:http'\nimport 'node:sqlite'",
    "new Request('http://localhost/')",
    'Response.json({})',
    `fs.writeFileSync('${path}-ready','ok')`,
    `if (fs.readFileSync('${path}-activate','utf8') !== 'start') process.exit(1)`,
    'process.execArgv.length = 0',
  ].join('\n')
}
// Run in the real __main__ module without the preload names. As in an
// ordinary launch, __file__ is absolute and sys.argv[0] stays as written.
const python = [
  'def potty_start():',
  '    import fastapi, sqlite3, uvicorn, sys, os',
  "    with open('/tmp/potty-ready', 'w') as f: f.write('ok')",
  "    with open('/tmp/potty-activate') as f:",
  "        if f.read() != 'start': raise RuntimeError('No activation')",
  '    sys.argv = sys.argv[1:]',
  "    globals()['__file__'] = os.path.abspath(sys.argv[0])",
  "    del globals()['potty_start']",
  "    with open(__file__, 'rb') as f: return compile(f.read(), __file__, 'exec')",
  'exec(potty_start())',
].join('\n')
export type Standby = { service: string; pid: number; vitePid?: number }

export async function startStandby(
  vm: KernelHandle,
  input: RuntimeTarget,
): Promise<Standby> {
  const target = approved(input)
  const pid = await launch(vm, target, 'main')
  const { service } = target
  if (target.runtime === 'vite') {
    const vitePid = await launch(vm, target, 'vite')
    return { service, pid, vitePid }
  }
  return { service, pid }
}

async function launch(
  vm: KernelHandle,
  target: RuntimeTarget,
  kind: keyof typeof paths,
) {
  const vite = kind === 'vite'
  const path = paths[kind]
  const { entry, port } = vite ? viteLauncher : target
  const argv =
    target.runtime === 'fastapi'
      ? ['/usr/local/bin/python3', '-c', python, entry]
      : ['/usr/local/bin/node', '--import', path + '-preload.mjs', entry]
  const launch = await vm.exec(
    '/bin/sh',
    [
      '-eu',
      '-c',
      [
        vite ? '' : 'mkdir /tmp/potty-app',
        'cd /tmp/potty-app',
        vite ? '' : ': > "$1"',
        'log=$2; prefix=$3; shift 3',
        'mkfifo "$prefix-activate"',
        'cat > "$prefix-preload.mjs"',
        launchLogged,
        'until test -s "$prefix-ready"; do kill -0 "$pid"; sleep 0.1; done',
        'echo "$pid"',
      ].join('\n'),
      'prepare',
      entry,
      logFile(vite ? 'vite' : target.service),
      path,
      ...argv,
    ],
    {
      env: { PORT: String(port) },
      input: preload(kind),
      maxBuffer: 4096,
      signal: AbortSignal.timeout(90000),
    },
  )
  const pid = Number(launch.stdout)
  if (launch.exitCode !== 0 || !Number.isSafeInteger(pid) || pid <= 1)
    throw Error('Could not prepare interpreter')
  return pid
}

export async function finishStandby(
  vm: KernelHandle,
  action: 'start-main' | 'start-vite' | 'discard-vite',
) {
  const released = await vm.exec(
    '/bin/sh',
    [
      '-ec',
      action === 'discard-vite'
        ? 'rm -f "$1-preload.mjs" "$1-ready" "$1-activate"'
        : // Node worker threads inherit --import. Leave them an empty module.
          ': > "$1-preload.mjs"; rm "$1-ready"; printf start > "$1-activate"; rm "$1-activate"',
      'activate',
      action === 'start-main' ? paths.main : paths.vite,
    ],
    { maxBuffer: 1024, signal: AbortSignal.timeout(10000) },
  )
  if (released.exitCode !== 0)
    throw Error('Could not activate prepared interpreter')
}
