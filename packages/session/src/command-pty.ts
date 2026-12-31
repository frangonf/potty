import { CommandStream, type ShellReport } from './command-stream.ts'
import type { Machine } from './types.ts'

export type Submission = { ordinal: number; script: string; capture: boolean }

// One fresh offline machine and one interactive ash per command shell.
// Read control lines from a pipe so queued keystrokes can't become commands.
// Source the unmodified script from a second pipe with stdin on /dev/tty.
// No script files, command-line arguments containing user text or shell history.
const prepare =
  'umask 077 && mkdir /tmp/potty-shell && cd /tmp/potty-shell && mkfifo control source'
const launch = 'exec 9<>/tmp/potty-shell/control && exec /bin/sh -i <&9 9>&-'
const submit =
  'cd /tmp/potty-shell && test -p control && test -p source && printf "%s\\n" "$1" > control && cat > source'

// Drop unread typeahead before a new command can read from the TTY. Leave
// the previous termios settings in place, including the user's echo mode.
const drain =
  '(mode=$(/bin/stty -g) && /bin/stty -icanon min 0 time 0 && /bin/cat >/dev/null && /bin/stty "$mode") </dev/tty'

// Cancel unfinished control strings, return to the primary screen, reset
// rendition (including concealment) and show the cursor before the next
// interval. These are emulation instructions, never part of a transcript.
const reset = new TextEncoder().encode('\x18\x1b[?1047l\x1b[0m\x1b[?25h')

export class CommandPty {
  #vm: Pick<Machine, 'exec' | 'spawn'>
  #token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  #stream: CommandStream
  #resolve?: (value: ShellReport) => void
  #status = 0
  #tty?: { pid: number; pts: number }
  #owners = new Set<string>()

  constructor(
    vm: Pick<Machine, 'exec' | 'spawn'>,
    started: (ordinal: number) => void,
  ) {
    this.#vm = vm
    this.#stream = new CommandStream(this.#token, (id, write) => {
      if (id > 1) write(reset)
      started(id)
    })
  }

  async #holders(device: string) {
    const { exitCode, stdout } = await this.#vm.exec('/bin/fuser', [device], {
      maxBuffer: 4096,
    })
    const ids = stdout.trim().split(/\s+/)
    if (exitCode !== 0 || !ids.every((id) => /^[1-9]\d*$/.test(id)))
      throw Error('Cannot identify terminal owners')
    return ids
  }

  async spawn({ cols, rows }: { cols: number; rows: number }) {
    const setup = await this.#vm.exec('/bin/sh', ['-c', prepare])
    if (setup.exitCode !== 0) throw Error('Could not prepare command shell')
    // The guest already has an init shell. Remember holders before the
    // interactive shell exists, so our first script cannot add to this set.
    try {
      this.#owners = new Set(await this.#holders('/dev/tty'))
    } catch {
      this.#stream.withhold()
    }
    const pty = await this.#vm.spawn('/bin/sh', ['-c', launch], {
      cols,
      rows,
      cwd: '/work',
      env: { TERM: 'xterm-256color', PS1: '', PS2: '' },
    })
    this.#tty = { pid: pty.pid, pts: pty.pts }
    this.#owners.add(String(pty.pid))
    return pty
  }

  get active() {
    return this.#stream.active
  }

  async run({ ordinal, script, capture }: Submission): Promise<ShellReport> {
    if (!this.#tty) throw Error('Command shell has not opened')
    this.#stream.begin(ordinal, capture)
    const tag = this.#token + ':' + ordinal
    // ash displays PS1 after a foreground command, including after SIGINT.
    // Keep it out of child shells. Encode PWD so delimiters in a directory
    // name cannot terminate a record. Shell metadata is always untrusted.
    const prompt =
      '\\036' +
      tag +
      ':E:$?:$(jobs -p):$(command printf "%s" "$PWD" | /bin/base64 -w0)\\037'
    const line =
      "PS1='" +
      prompt +
      "'; export -n PS1 && " +
      drain +
      ' && . /tmp/potty-shell/source </dev/tty'
    const input =
      "command printf '\\036" +
      tag +
      ":S\\037'\n(exit " +
      this.#status +
      ')\n' +
      script +
      '\n'
    const reply = Promise.withResolvers<ShellReport>()
    this.#resolve = reply.resolve
    const sent = this.#vm
      .exec('/bin/sh', ['-c', submit, 'potty', line], {
        input,
        maxBuffer: 4096,
      })
      .then((result) => {
        if (result.exitCode !== 0) throw Error('Command delivery failed')
      })
    const [report] = await Promise.all([reply.promise, sent])
    // jobs -p misses children left behind by a nested or detached shell.
    // Check the guest PTY after *every* command, including uncaptured ones.
    // Any other holder, or an inconclusive check, invalidates future capture.
    if (!report.ambiguous) {
      try {
        // A child can open the controlling terminal through /dev/tty
        // without retaining the PTY device. Check both names separately.
        const pts = await this.#holders('/dev/pts/' + this.#tty.pts)
        if (pts.length === 1 && pts[0] === String(this.#tty.pid)) {
          const shared = await this.#holders('/dev/tty')
          // Further PTY chunks can arrive during either probe.
          if (
            shared.every((pid) => this.#owners.has(pid)) &&
            !this.#stream.ambiguous
          )
            return report
        }
      } catch {
        // The foreground command still has a report.
      }
      this.#stream.withhold()
      return { ...report, transcript: null, ambiguous: true }
    }
    return report
  }

  feed(
    data: Uint8Array,
    write: (chunk: Uint8Array) => void,
    frame: () => void,
  ) {
    const report = this.#stream.feed(data, write)
    if (!report) return
    frame()
    this.#status = report.exitCode
    this.#resolve!(report)
    this.#resolve = undefined
  }
}
