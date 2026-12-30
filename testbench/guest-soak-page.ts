import {
  keyEvent,
  openTerminal,
  type Snapshot,
  type TerminalHandle,
  type TerminalInput,
} from '@potty/session'
import { createGuest } from '@potty/session/guest'
import {
  acknowledgement,
  marker,
  memorySample,
  output,
} from './guest-soak-assert.ts'
import { watchOutput } from './soak-output.ts'

const initialSize = { cols: 80, rows: 24 }

// Only x is a measured key. All other triggers are fixed probe operations.
// Use one printf per response so the PTY doesn't need to echo any commands.
const reader = String.raw`
stty -echo -icanon min 1 time 0 || exit 1
i=0 r=0 m=0
printf '\033[2J\033[HREADY-%d!' "$$"
while read -r -n 1 key; do
  case "$key" in
    x) i=$((i+1)); printf '\033[2J\033[HACK-%d!' "$i" ;;
    r) r=$((r+1)); set -- $(stty size)
       printf '\033[2J\033[HSIZE-%d-%sx%s!' "$r" "$2" "$1" ;;
    p) printf '\033[2J\033[HPRIMARY' ;;
    a) printf '\033[?1049h\033[2J\033[HALTERNATE' ;;
    b) printf '\033[?1049l' ;;
    d) : > /tmp/guest-probe-drain || exit 1 ;;
    m) m=$((m+1)); total= available=
       while read -r name value unit rest; do
         [ "$unit" = kB ] || continue
         case "$name" in
           MemTotal:) total=$value ;;
           MemAvailable:) available=$value ;;
         esac
         [ -n "$total" ] && [ -n "$available" ] && break
       done </proc/meminfo
       printf '\033[2J\033[HMEM-%d-%s-%s!' "$m" "$total" "$available" ;;
    *) exit 2 ;;
  esac
done`

// Keep the writer in the foreground. The stop flag lives only in this
// disposable guest. No child writer survives the corresponding drain marker.
const writer = String.raw`
stty -echo || exit 1
printf '\033[2J\033[HREADY-%d!' "$$"
while IFS= read -r cycle; do
  while [ ! -e /tmp/guest-probe-drain ]; do
    printf '\r\033[32m%03000d\033[0m\r\n' "$cycle"
    sleep 0.02 || exit 1
  done
  rm /tmp/guest-probe-drain || exit 1
  printf '\033[2J\033[HDRAIN-%d!' "$cycle"
done`

type Press = {
  started: number
  released: boolean
  frame?: number
  elapsed?: number
}

export async function start() {
  const screen = document.querySelector('#screen')
  if (!screen) throw Error('Missing guest screen')
  const workspace = await createGuest({
    assets: '/potty/',
    initialSize,
    sessionLimit: 2,
  })
  const handles: TerminalHandle[] = []
  const unsubscribe: (() => void)[] = []
  let grid = initialSize
  let keys = 0,
    resizes = 0,
    samples = 0,
    outputSnapshots = 0
  let active = 0,
    drained = 0
  let watch: ReturnType<typeof watchOutput> | undefined
  let press: Press | undefined
  let failure: Error | undefined
  let wake: (() => void) | undefined

  // Operations are sequential. A single waiter is woken by a snapshot, input
  // release or animation frame. A failure between operations stays latched.
  function fail(reason: string) {
    failure ??= Error(reason)
    wake?.()
  }
  function ensure(ok: unknown, reason: string): asserts ok {
    if (failure) throw failure
    if (!ok) throw Error(reason)
  }
  function wait(stage: string, ready: () => boolean) {
    ensure(!wake, 'Concurrent guest operations')
    if (ready()) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => fail('Guest timed out waiting for ' + stage),
        8000,
      )
      wake = () => {
        try {
          if (failure) throw failure
          if (!ready()) return
          resolve()
        } catch (error) {
          reject(error)
        }
        clearTimeout(timer)
        wake = undefined
      }
    })
  }
  async function open(script: string, draw: (frame: Snapshot) => void) {
    const handle = await openTerminal(workspace, {
      argv: ['/bin/sh', '-c', script],
    })
    handles.push(handle)
    const view = {
      id: handle.sessionId,
      pid: 0,
      frame: undefined as Snapshot | undefined,
      send(input: TerminalInput) {
        if (failure) return
        try {
          if (!handle.send(input)) fail('Guest input refused')
        } catch {
          fail('Guest input failed')
        }
      },
    }
    unsubscribe.push(
      handle.subscribe((event) => {
        if (event.type !== 'ready' && event.type !== 'snapshot')
          return fail('Unexpected guest ' + event.type)
        if (event.sessionId !== view.id) return fail('Guest session changed')
        if (event.type === 'ready') {
          if (view.pid || event.readOnly || event.pid < 1)
            return fail('Invalid guest controller')
          view.pid = event.pid
        } else {
          view.frame = event.snapshot
          try {
            draw(view.frame)
          } catch {
            return fail('Invalid guest screen')
          }
          wake?.()
        }
      }),
    )
    await wait('guest shell', () =>
      marker(view.frame, initialSize, 'READY-' + view.pid + '!'),
    )
    return view
  }

  function draw(frame: Snapshot) {
    screen!.textContent = frame.visibleLines.map((line) => line.text).join('\n')
    if (!acknowledgement(frame, grid, keys, !!press)) return
    const key = press
    if (key && key.frame === undefined) {
      key.frame = requestAnimationFrame(() => {
        key.elapsed = performance.now() - key.started
        wake?.()
      })
    }
  }

  function keyboard(event: KeyboardEvent) {
    const started = performance.now()
    event.preventDefault()
    const key = keyEvent(event)
    if (
      !key ||
      key.text !== 'x' ||
      key.code !== 'KeyX' ||
      key.mods ||
      event.repeat
    )
      return fail('Unexpected guest key')
    if (event.type === 'keydown') {
      if (press || wake) return fail('Overlapping guest key')
      press = { started, released: false }
      control.send(key)
    } else {
      if (!press || press.released) return fail('Unmatched guest key release')
      press.released = true
      control.send({ ...key, action: 'release' })
      wake?.()
    }
  }

  async function dispose() {
    window.removeEventListener('keydown', keyboard)
    window.removeEventListener('keyup', keyboard)
    if (press?.frame !== undefined) cancelAnimationFrame(press.frame)
    fail('Guest probe closed')
    for (const off of unsubscribe) off()
    try {
      await Promise.all(handles.map((handle) => handle.detach()))
    } finally {
      await workspace.dispose()
    }
  }

  type View = Awaited<ReturnType<typeof open>>
  let control: View, loadView: View
  try {
    control = await open(reader, draw)
    loadView = await open(writer, (frame) => {
      if (frame.cols !== 80 || frame.rows !== 24 || frame.isAltScreen)
        return fail('Guest output grid changed')
      if (active && output(frame, active)) {
        outputSnapshots++
        watch?.frame(performance.now())
      }
    })
    ensure(
      control.id !== loadView.id && control.pid !== loadView.pid,
      'Guest shells not distinct',
    )
  } catch {
    const reason = failure ?? Error('Guest probe setup failed')
    await dispose()
    throw reason
  }

  let expected = 'READY-' + control.pid + '!'
  async function show(trigger: string, text: string, alternate = false) {
    control.send({ type: 'input', text: trigger })
    await wait('control marker', () =>
      marker(control.frame, grid, text, alternate),
    )
    expected = text
  }
  window.addEventListener('keydown', keyboard)
  window.addEventListener('keyup', keyboard)
  return {
    async ack(n: number) {
      const key = press
      ensure(key && n === keys + 1, 'Unexpected guest key count')
      await wait(
        'acknowledgement',
        () => key.released && key.elapsed !== undefined,
      )
      expected = 'ACK-' + n + '!'
      ensure(
        marker(control.frame, grid, expected),
        'Guest acknowledgement changed',
      )
      keys = n
      press = undefined
      return key.elapsed!
    },
    async resize(cols: number, rows: number) {
      grid = { cols, rows }
      control.send({ type: 'resize', cols, rows })
      await show('r', 'SIZE-' + (resizes + 1) + '-' + cols + 'x' + rows + '!')
      resizes++
    },
    async screens() {
      await show('p', 'PRIMARY')
      await show('a', 'ALTERNATE', true)
      await show('b', 'PRIMARY')
    },
    async load(cycle: number) {
      ensure(
        !active && cycle === drained + 1 && cycle <= 10,
        'Unexpected guest load cycle',
      )
      active = cycle
      const before = outputSnapshots
      loadView.send({ type: 'input', text: cycle + '\n' })
      await wait('colored output', () => outputSnapshots > before)
    },
    async drain(cycle: number) {
      ensure(
        active && active === cycle && watch,
        'Unexpected guest drain cycle',
      )
      const progress = watch.finish(performance.now())
      watch = undefined
      active = 0
      control.send({ type: 'input', text: 'd' })
      await wait('output drain', () =>
        marker(loadView.frame, initialSize, 'DRAIN-' + cycle + '!'),
      )
      drained = cycle
      return progress
    },
    async check(startOutput = false) {
      if (active) {
        const before = outputSnapshots
        await wait('sustained output', () => outputSnapshots > before)
      }
      const { sessions } = await workspace.list()
      ensure(sessions.length === 2, 'Guest session count changed')
      for (const view of [control, loadView]) {
        const session = sessions.find((session) => session.id === view.id)
        const size = view === control ? grid : initialSize
        ensure(
          session &&
            session.pid === view.pid &&
            session.attached &&
            !session.observers &&
            session.cols === size.cols &&
            session.rows === size.rows,
          'Guest session changed',
        )
      }
      ensure(
        !press && marker(control.frame, grid, expected),
        'Guest control screen changed',
      )
      const idle = drained
        ? 'DRAIN-' + drained + '!'
        : 'READY-' + loadView.pid + '!'
      ensure(
        active || marker(loadView.frame, initialSize, idle),
        'Unexpected idle guest output',
      )
      if (startOutput) {
        ensure(active && !watch, 'Unexpected guest output phase')
        watch = watchOutput(performance.now())
      }
      return { keys, resizes, outputSnapshots }
    },
    async memory() {
      samples++
      control.send({ type: 'input', text: 'm' })
      const read = () => memorySample(control.frame!, grid, samples)
      await wait('memory sample', () => !!read())
      expected = control.frame!.visibleLines[0]!.text
      return read()!
    },
    dispose,
  }
}
