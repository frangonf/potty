import wire from '../protocol/wire.cjs'

// One opt-in task per worker. Observe the PTY without changing what Ghostty
// receives. Any non-linear or malformed output invalidates the entire copy.
export class TaskTranscript {
  /** @type {TextDecoder | null} */
  #decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  #cr = false
  #text = ''
  #truncated = false

  /** @param {Uint8Array} chunk */
  push(chunk) {
    if (!this.#decoder) return
    try {
      let text = this.#decoder.decode(chunk, { stream: true })
      if (!text) return
      if (this.#cr) text = '\r' + text
      this.#cr = text.endsWith('\r')
      if (this.#cr) text = text.slice(0, -1)
      text = text.replaceAll('\r\n', '\n')
      if (!wire.isLinearText(text)) return this.#discard()
      this.#text += text
      if (this.#text.length > wire.TRANSCRIPT_LIMIT) {
        this.#truncated = true
        this.#text = this.#text
          .slice(-wire.TRANSCRIPT_LIMIT)
          .replace(/^[\uDC00-\uDFFF]/u, '')
      }
    } catch {
      this.#discard()
    }
  }

  #discard() {
    this.#decoder = null
    this.#text = ''
  }

  finish() {
    if (!this.#decoder || this.#cr) return null
    try {
      this.#decoder.decode()
      return { text: this.#text, truncated: this.#truncated }
    } catch {
      return null
    }
  }
}
