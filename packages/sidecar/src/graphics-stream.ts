// Ghostty's freestanding build consumes APC but does not implement graphics.
// Observe only 7-bit APC G and screen lifecycle boundaries. All original bytes
// still go through the VT, including cancelled and unrecognised sequences.
type Sink = {
  write(bytes: Uint8Array): void
  command(data: string, overflow: boolean): void
  control(command: string): void
  cancel(): void
  plain(): void
}

type State =
  'text' | 'escape' | 'g0' | 'apc' | 'graphics' | 'end' | 'csi' | 'opaque'
const ESC = 27,
  ST = 92,
  BEL = 7
const decoder = new TextDecoder('utf-8', { ignoreBOM: true })

export class GraphicsStream {
  #sink: Sink
  #state: State = 'text'
  #osc = false
  #escaped = false
  #control = ''
  // One 4 KiB base64 fragment plus a bounded parameter list.
  #bytes = new Uint8Array(4096 + 512)
  #used = 0
  #overflow = false

  constructor(sink: Sink) {
    this.#sink = sink
  }

  push(data: Uint8Array) {
    let written = 0
    const through = (end: number) => {
      if (end > written) this.#sink.write(data.subarray(written, end))
      written = end
    }
    for (let i = 0; i < data.length; i++) {
      if (this.#state === 'text') {
        // A shell prompt or ordinary text ends a stranded upload. An
        // intervening cursor escape is valid until the last fragment.
        if (data[i] !== ESC) this.#sink.plain()
        i = data.indexOf(ESC, i)
        if (i === -1) break
        this.#state = 'escape'
        continue
      }
      const c = data[i]!
      if (c === 24 || c === 26) {
        if (this.#state === 'graphics' || this.#state === 'end')
          this.#sink.cancel()
        this.#state = 'text'
        continue
      }
      if (this.#state === 'opaque') {
        if ((this.#osc && c === BEL) || (this.#escaped && c === ST))
          this.#state = 'text'
        this.#escaped = c === ESC && !this.#escaped
        continue
      }
      if (this.#state === 'end') {
        if (c === ST) {
          through(i + 1)
          this.#state = 'text'
          this.#sink.command(
            decoder.decode(this.#bytes.subarray(0, this.#used)),
            this.#overflow,
          )
          continue
        }
        this.#sink.cancel()
        this.#state = 'escape'
      }
      if (c === ESC) {
        this.#state = this.#state === 'graphics' ? 'end' : 'escape'
        continue
      }
      if (this.#state === 'g0') {
        // tmux can restore ASCII (ESC ( B) or DEC line drawing (ESC ( 0)
        // between chunks. The selector belongs to the escape, even across reads.
        if (c !== 66 && c !== 48) this.#sink.plain()
        this.#state = 'text'
        continue
      }
      if (this.#state === 'graphics') {
        if (this.#used < this.#bytes.length) this.#bytes[this.#used++] = c
        else this.#overflow = true
        continue
      }
      if (this.#state === 'csi') {
        // Match numeric parameters as the VT sees them. Ignore embedded
        // controls and collapse padding before applying the length bound.
        if (c < 32 || c === 127) continue
        if (c >= 48 && c <= 57 && /(?:^|[;?])0$/.test(this.#control))
          this.#control = this.#control.slice(0, -1)
        if (this.#control.length < 64) this.#control += String.fromCharCode(c)
        if (c >= 64 && c <= 126) {
          if (
            /^(?:[023]?J|\?[0-9;]*(?:47|1049|2026)[0-9;]*[hl])$/.test(
              this.#control,
            )
          ) {
            through(i + 1)
            this.#sink.control(this.#control)
          }
          this.#state = 'text'
        }
        continue
      }
      if (this.#state === 'apc' && c === 71) {
        this.#state = 'graphics'
        this.#used = 0
        this.#overflow = false
      } else if (
        this.#state === 'apc' ||
        c === 93 ||
        c === 80 ||
        c === 88 ||
        c === 94
      ) {
        this.#osc = this.#state !== 'apc' && c === 93
        this.#escaped = false
        this.#state = 'opaque'
      } else if (c === 95) this.#state = 'apc'
      else if (c === 40) this.#state = 'g0'
      else if (c === 91) {
        this.#state = 'csi'
        this.#control = ''
      } else {
        this.#state = 'text'
        if (c === 99) {
          through(i + 1)
          this.#sink.control('reset')
        }
      }
    }
    through(data.length)
  }
}
