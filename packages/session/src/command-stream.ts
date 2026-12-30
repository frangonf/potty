import { TaskTranscript } from '../../sidecar/src/transcript.ts'
import type { Transcript } from './index.ts'

export type ShellReport = {
  ordinal: number
  exitCode: number
  cwd: string
  transcript: Transcript | null
  ambiguous: boolean
}

function invalid(): never {
  throw Error('Invalid shell boundary')
}

type Feed = (bytes: Uint8Array) => void
const decode = new TextDecoder('utf-8', { fatal: true })

// Shell records are untrusted presentation hints, even with a random prefix.
// Only strip our records. Forward arbitrary other bytes untouched to the VT,
// including OSC 133 and alternate-screen sequences. Never decode the entire PTY.
export class CommandStream {
  #prefix: Uint8Array
  #pending?: Uint8Array
  #ordinal = 0
  #state: 'idle' | 'submitted' | 'running' = 'idle'
  #ambiguous = false
  #transcript?: TaskTranscript
  #started: (ordinal: number, write: Feed) => void

  constructor(token: string, started: (ordinal: number, write: Feed) => void) {
    this.#prefix = new TextEncoder().encode('\x1e' + token + ':')
    this.#started = started
  }

  get ambiguous() {
    return this.#ambiguous
  }

  get active() {
    return this.#state === 'running' ? this.#ordinal : undefined
  }

  begin(ordinal: number, capture: boolean) {
    if (this.#state !== 'idle' || ordinal !== this.#ordinal + 1) invalid()
    this.#ordinal = ordinal
    this.#state = 'submitted'
    this.#transcript =
      capture && !this.#ambiguous ? new TaskTranscript() : undefined
  }

  withhold() {
    this.#ambiguous = true
    this.#transcript = undefined
  }

  #record(record: string, write: Feed): ShellReport | undefined {
    if (this.#state === 'submitted' && record === this.#ordinal + ':S') {
      this.#state = 'running'
      this.#started(this.#ordinal, write)
      return
    }
    const parts =
      /^([1-9]\d*):E:(\d{1,3}):([\d\r\n]*):([A-Za-z0-9+/]+=*)$/.exec(record)
    if (!parts) invalid()
    const ordinal = Number(parts[1])
    // ash can redisplay the previous prompt on a background job transition.
    const previous = this.#ordinal - Number(this.#state === 'submitted')
    if (this.#state !== 'running' && ordinal === previous) {
      this.withhold()
      return
    }
    const exitCode = Number(parts[2])
    if (ordinal !== this.active || exitCode > 255) invalid()
    if (parts[3]) this.withhold()
    const cwd = decode.decode(
      Uint8Array.from(atob(parts[4]!), (c) => c.charCodeAt(0)),
    )
    if (
      !cwd.startsWith('/') ||
      cwd.length > 4096 ||
      /[\x00-\x1f\x7f-\x9f]/.test(cwd)
    )
      invalid()
    const transcript = this.#transcript?.finish() ?? null
    this.#transcript = undefined
    this.#state = 'idle'
    return { ordinal, exitCode, cwd, transcript, ambiguous: this.#ambiguous }
  }

  feed(data: Uint8Array, write: Feed) {
    if (this.#pending) {
      const both = new Uint8Array(this.#pending.length + data.length)
      both.set(this.#pending)
      both.set(data, this.#pending.length)
      this.#pending = undefined
      data = both
    }
    let report: ShellReport | undefined
    const output = (bytes: Uint8Array) => {
      if (!bytes.length) return
      if (this.#state !== 'running') this.withhold()
      this.#transcript?.push(bytes)
      write(bytes)
    }
    let from = 0
    const prefix = this.#prefix
    for (let i = data.indexOf(30); i !== -1; i = data.indexOf(30, i + 1)) {
      if (!prefix.every((b, j) => i + j >= data.length || data[i + j] === b))
        continue
      output(data.subarray(from, i))
      const end = data.indexOf(31, i + prefix.length)
      if ((end === -1 ? data.length : end) - i > 8192) invalid()
      if (end === -1) {
        this.#pending = data.slice(i)
        from = data.length
        break
      }
      const record = decode.decode(data.subarray(i + prefix.length, end))
      report = this.#record(record, write) ?? report
      i = end
      from = end + 1
    }
    output(data.subarray(from))
    if (report && this.#ambiguous)
      return { ...report, ambiguous: true, transcript: null }
    return report
  }
}
