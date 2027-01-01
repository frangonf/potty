import {
  openFramebuffer,
  type Framebuffer,
  type ReviewDisk,
} from '@potty/session/experimental/graphics'
import {
  inputKey,
  resolution,
  widgetInput,
  widgetKey,
  widgetShortcut,
  widgetStatus,
  type Command,
} from './input.ts'

declare const STUDIO_SHA256: string
declare const CALCULATOR_SHA256: string
declare const EDITOR_SHA256: string | null
declare const QT_DISK: ReviewDisk | null
declare const GTK_DISK: ReviewDisk | null
let vm: Framebuffer | undefined
let editor = false
let palette = false
const life = new AbortController()
let control: WritableStreamDefaultWriter<Uint8Array | string> | undefined
let closing = false
let credit = true
let pending: string | undefined

// Keep one frame in transit, even when the browser suspends a hidden tab.
// The Qt scene can supersede an earlier result while waiting for credit.
function capture(result?: string) {
  if (closing) return
  if (!credit) {
    pending = result
    return
  }
  const frame = vm?.frame()
  if (!frame || !vm?.inputReady) throw Error('Missing Linux graphics devices')
  credit = false
  pending = undefined
  postMessage(
    { type: 'frame', frame, result },
    { transfer: [frame.data.buffer] },
  )
}

async function shutdown(reason?: string) {
  if (closing) return
  closing = true
  actions.release()
  try {
    life.abort()
    await vm?.dispose()
  } finally {
    postMessage({ type: 'closed', reason })
  }
}

async function start(app: string, mode: string) {
  const calculator = app === 'calculator' && QT_DISK !== null
  editor = app === 'editor' && QT_DISK !== null && EDITOR_SHA256 !== null
  palette = app === 'palette' && GTK_DISK !== null && mode === '800'
  const disk = palette ? GTK_DISK! : calculator || editor ? QT_DISK! : undefined
  if (!disk && app !== 'mosaic' && app !== 'scope')
    throw Error('Unsupported app')
  const program = await openFramebuffer({
    size: resolution(mode),
    memoryMiB: disk ? 384 : 128,
    argv: palette
      ? ['/usr/local/bin/palette']
      : editor
        ? ['/tmp/editor']
        : calculator
          ? ['/usr/local/bin/calculator']
          : ['/tmp/studio', app],
    file: palette
      ? undefined
      : editor
        ? {
            url: './editor',
            name: 'editor',
            sha256: EDITOR_SHA256!,
            executable: true,
          }
        : calculator
          ? {
              url: './Calculator.qml',
              name: 'Calculator.qml',
              sha256: CALCULATOR_SHA256,
            }
          : {
              url: './studio',
              name: 'studio',
              sha256: STUDIO_SHA256,
              executable: true,
            },
    disk,
    signal: life.signal,
  })
  if (closing) return program.dispose()
  vm = program
  if (!disk) control = program.stdin.getWriter()
  let error = ''
  let partial = ''
  let mixer: RegExpExecArray | null = null
  let cards: RegExpExecArray | null = null
  const stderr = program.stderr.pipeTo(
    new WritableStream({
      write(bytes) {
        const text = new TextDecoder().decode(bytes)
        if (!disk) {
          error = (error + text).slice(-256)
          return
        }
        const lines = (partial + text).split('\n')
        partial = lines.pop()!.slice(-64)
        for (const line of lines) {
          if (palette) {
            mixer = /^mix:(\d{1,7}):(#[A-F0-9]{6}|invalid)$/.exec(line) ?? mixer
            cards = /^cards:(\d{1,7}):([0-4])$/.exec(line) ?? cards
            continue
          }
          const value = editor
            ? widgetStatus(line)
            : /^qml: display=(Error|[.e+\d-]{1,24})$/.exec(line)?.[1]
          // Status lines are for this page, never part of an exit reason.
          if (value) capture(value)
          else error = (error + line + '\n').slice(-256)
        }
      },
    }),
  )
  // The compact apps send one byte per completed frame and wait for credit.
  const stdout = program.stdout.pipeTo(
    new WritableStream({
      write() {
        if (!disk) capture()
        if (palette && mixer && cards) {
          const colour =
            mixer[2] === 'invalid' ? 'Enter six hex digits' : mixer[2]
          capture(
            `Mixer ${mixer[1]} · Swatches ${cards[1]} · ${colour} · ${cards[2]} saved`,
          )
        }
      },
    }),
  )
  const drained = Promise.all([stdout, stderr, program.ended])
  if (palette) {
    // The launcher exits on the first child exit. Other X11 processes
    // may still hold stream descriptors until the guest is disposed.
    const code = await Promise.race([
      program.ended,
      drained.then(([, , code]) => code),
    ])
    return shutdown(code === 0 ? 'Stopped' : 'Linux display closed')
  }
  await drained
  await shutdown((disk ? error + partial : error) || 'The Linux app exited')
}

async function handle(command: Command) {
  if (closing) return
  switch (command.type) {
    case 'start':
      return start(command.app, command.mode)
    case 'stop':
      return shutdown()
    case 'next':
      credit = true
      if (pending !== undefined) return capture(pending)
      return control?.write('n')
    case 'resize':
      if (!control) return
      vm?.resize(resolution(command.mode))
      return control?.write('r')
    case 'release':
      actions.release()
      vm?.release()
      break
    case 'key': {
      if (
        !(editor || palette ? widgetKey(command.code) : inputKey(command.code))
      )
        return
      vm?.key(command.code, command.down)
      break
    }
    case 'shortcut':
      if (
        !(editor || (palette && command.code === 'KeyA')) ||
        !widgetShortcut(command.code)
      )
        return
      vm?.key('ControlLeft', true)
      vm?.key(command.code, true)
      vm?.key(command.code, false)
      vm?.key('ControlLeft', false)
      break
    case 'pointer':
      vm?.pointer(...command.position, command.down)
      break
  }
}
const actions = widgetInput(
  (entry) => void handle(entry).catch((error) => shutdown(error.message)),
)
onmessage = ({ data }: MessageEvent<Command>) => {
  if (closing) return
  if (
    (editor || palette) &&
    (data.type === 'key' || data.type === 'shortcut' || data.type === 'pointer')
  ) {
    try {
      actions.send(data)
    } catch (error) {
      void shutdown(error.message)
    }
    return
  }
  void handle(data).catch((error) => shutdown(error.message))
}
