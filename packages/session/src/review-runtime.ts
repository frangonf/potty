import { MemoryFs, type KernelHandle } from 'unkernel/web'
import {
  MAX_WORK_BYTES,
  validateFiles,
  type WorkFile,
} from '../../protocol/src/files.ts'
import { serviceOrder, type ReviewManifest } from '../../protocol/src/review.ts'
import { runtimeTarget } from './review-prepare.ts'
import { finishStandby, type Standby } from './review-standby.ts'
import { launchLogged, logFile, logDiagnostic } from './review-output.ts'

export { logFile }

export const REVIEW_ROOT = '/tmp/potty-app'
const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

/** One-way staging, before starting any PR-controlled process. The guest
 * never sees the frontend files or a host filesystem. All edits live on
 * the guest tmpfs, so a reset restores bytes and SQLite state together. */
export async function installReview(
  vm: KernelHandle,
  files: WorkFile[],
  prepared = false,
) {
  const tree = new MemoryFs()
  for (const { path, bytes } of files)
    if (path.startsWith('server/')) tree.writeFile('/' + path.slice(7), bytes)
  const mount = await vm.mount('/potty-ci', tree, { readOnly: true })
  try {
    const result = await vm.exec(
      '/bin/sh',
      [
        '-ec',
        (prepared ? 'test -d "$1"' : 'mkdir "$1"') +
          ' && cp -R /potty-ci/. "$1/" && chmod -R u+rwX "$1"',
        'stage',
        REVIEW_ROOT,
      ],
      { signal: AbortSignal.timeout(60000), maxBuffer: 4096 },
    )
    if (result.exitCode !== 0)
      throw Error('Could not stage review files: ' + result.stderr)
  } finally {
    await mount.unmount()
  }
}

// Resolve and pin the containing directory once. A renamed project or
// symlinked parent must not redirect an editor operation elsewhere. An open
// descriptor pins the selected inode until a read or replacement completes.
const selected = `
cd -P "$1"
test "$(pwd -P)" = "$1"
file=./$2
regular() {
  test -f "$1" && test ! -L "$1" && test "$(stat -c %h "$1")" = 1
}
regular "$file" || exit 1
exec 3<"$file"
current() {
  test "$(pwd -P)" = "$1" && regular "$file" && test "$file" -ef /proc/self/fd/3
}
current "$1" || exit 1`
const replaceFile =
  selected +
  `
tmp=$(mktemp "$file.XXXXXX")
trap 'rm -f "$tmp"' EXIT
cat > "$tmp"
chmod "$(stat -c %a "$file")" "$tmp"
current "$1" && regular "$tmp" || exit 1
mv -fT "$tmp" "$file"`
const readFile = selected + '\ncat <&3; current "$1"'
function selectedPath(path: string) {
  const parts = path.split('/')
  const name = parts.pop()!
  return [[REVIEW_ROOT, ...parts].join('/'), name]
}

export function reviewFiles(vm: KernelHandle, manifest: ReviewManifest) {
  const paths = manifest.editable
  return {
    async write(path: string, bytes: Uint8Array) {
      if (!paths.includes(path)) throw Error('Expected a selected file')
      validateFiles([{ path, bytes }])
      // No user-controlled text is evaluated as a command. An atomic
      // rename lets a dev server observe complete files on the guest disk.
      const updated = await vm.exec(
        '/bin/sh',
        ['-ec', replaceFile, 'write', ...selectedPath(path)],
        {
          input: bytes,
          maxBuffer: 4096,
          signal: AbortSignal.timeout(10000),
        },
      )
      if (updated.exitCode !== 0)
        throw Error('Cannot write selected file ' + path)
    },
    async files() {
      const result: WorkFile[] = []
      let remaining = MAX_WORK_BYTES
      for (const path of paths) {
        const { stdout, exitCode } = await vm.exec(
          '/bin/sh',
          ['-ec', readFile, 'read', ...selectedPath(path)],
          {
            encoding: 'buffer',
            maxBuffer: Math.max(1, remaining),
            signal: AbortSignal.timeout(5000),
          },
        )
        remaining -= stdout.length
        if (exitCode !== 0 || remaining < 0)
          throw Error('Cannot read selected file ' + path)
        result.push({ path, bytes: stdout })
      }
      return result
    },
  }
}

// setsid detaches from the exec transport. The wrapper and descendants
// share a process group for explicit restarts. Two retries bound a crash
// loop. Server output remains untrusted even when the process has exited.
const supervisor = [
  'retries=$1; shift',
  'while :; do',
  '  "$@" && exit 0 || code=$?',
  '  [ "$retries" -gt 0 ] || exit "$code"',
  '  retries=$((retries - 1))',
  '  echo "Service failed. Restarting..." >&2',
  '  sleep 1',
  'done',
].join('\n')
class ServiceUnavailable extends Error {}

export async function runServices(
  vm: KernelHandle,
  manifest: ReviewManifest,
  develop: boolean,
  {
    restored,
    prepared,
    startup = 'strict',
  }: {
    restored?: Map<string, number>
    prepared?: Standby
    startup?: 'strict' | 'inspect'
  } = {},
) {
  const order = serviceOrder(manifest, develop)
  const pids = new Map(restored)
  async function start(name: string) {
    const service = manifest.services[name]!
    const { argv, port, cwd, restart } = service
    const launch = await vm.exec(
      '/bin/sh',
      [
        '-ec',
        'log=$1; shift; set -- /bin/sh -c "$@"\n' +
          launchLogged +
          '\necho "$pid"',
        'start',
        logFile(name),
        supervisor,
        name,
        restart === 'on-failure' ? '2' : '0',
        ...argv,
      ],
      {
        cwd: REVIEW_ROOT + '/' + cwd,
        env: { PORT: String(port) },
        maxBuffer: 4096,
        signal: AbortSignal.timeout(10000),
      },
    )
    const pid = Number(launch.stdout)
    if (launch.exitCode !== 0 || !Number.isSafeInteger(pid) || pid <= 1)
      throw Error('Could not launch ' + name)
    return wait(name, pid)
  }
  async function wait(name: string, pid: number) {
    const { port, health } = manifest.services[name]!
    pids.set(name, pid)
    const deadline = performance.now() + 60000
    let last = ''
    while (performance.now() < deadline) {
      try {
        const reply = await vm.fetch(
          'http://localhost:' + port + (health ?? '/'),
          { signal: AbortSignal.timeout(5000) },
        )
        await reply.body?.cancel()
        if (!health || reply.ok) return
        last = ' (HTTP ' + reply.status + ')'
      } catch {}
      const status = await vm.exec(
        '/bin/sh',
        ['-c', 'kill -0 "$1"', 'check', String(pid)],
        { signal: AbortSignal.timeout(3000) },
      )
      if (status.exitCode !== 0) break
      await delay(100)
    }
    const log = await vm.exec(
      '/bin/sh',
      ['-c', logDiagnostic, 'diagnostic', logFile(name)],
      { maxBuffer: 2048, signal: AbortSignal.timeout(3000) },
    )
    throw new ServiceUnavailable(
      name + ' failed its readiness check' + last + '. ' + log.stdout.trim(),
    )
  }
  function blocked(name: string) {
    return manifest.services[name]!.dependsOn.some((dep) => !pids.has(dep))
  }
  async function launch(name: string, initial = false, pid?: number) {
    try {
      if (pid !== undefined) await wait(name, pid)
      else await start(name)
    } catch (error) {
      // Only a failed readiness check for a known PID may leave the guest alive.
      // An unknown process, activation, transport or cleanup failure is fatal.
      if (
        !(error instanceof ServiceUnavailable) ||
        (initial && startup !== 'inspect')
      )
        throw error
      await stop(name)
      return 'unavailable' as const
    }
  }
  if (prepared) {
    const target = runtimeTarget(manifest, develop ? 'development' : 'review')
    if (
      restored ||
      !target ||
      target.service !== prepared.service ||
      (target.runtime === 'vite') !== (prepared.vitePid !== undefined)
    )
      throw Error('Incompatible prepared service')
    await finishStandby(vm, 'start-main')
    await launch(prepared.service, true, prepared.pid)
    if (prepared.vitePid !== undefined) {
      if (blocked('vite')) {
        // Inspection mode can retain a broken API for repair. Never
        // release its dependent process before the API becomes ready.
        pids.set('vite', prepared.vitePid)
        await stop('vite')
        await finishStandby(vm, 'discard-vite')
      } else {
        await finishStandby(vm, 'start-vite')
        await launch('vite', true, prepared.vitePid)
      }
    }
  } else if (!restored) {
    for (const name of order) {
      if (!blocked(name)) await launch(name, true)
    }
  }
  async function stop(name: string) {
    const pid = pids.get(name)
    if (!pid) return
    // All of this runs in disposable Linux. A stubborn process cannot
    // keep listening on the original port after restart.
    const stopped = await vm.exec(
      '/bin/sh',
      [
        '-c',
        'kill -TERM "-$1" 2>/dev/null || :; sleep 0.1; kill -KILL "-$1" 2>/dev/null || :',
        'stop',
        String(pid),
      ],
      { maxBuffer: 4096, signal: AbortSignal.timeout(5000) },
    )
    if (stopped.exitCode !== 0) throw Error('Could not stop service')
    pids.delete(name)
  }
  return {
    pids,
    ...reviewFiles(vm, manifest),
    async restart(name: string) {
      if (!order.includes(name)) throw Error('Unknown service')
      if (blocked(name)) throw Error('Unavailable service dependency')
      await stop(name)
      return launch(name)
    },
  }
}
