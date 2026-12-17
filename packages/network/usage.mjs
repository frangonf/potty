// Responses emits one JSON data line per event. Observe the first usable
// terminal usage report without buffering the rest of the response or
// retaining any prompt or reply. Missing/oversized reports stay uncounted.
/** @param {{ inputTokens: number, outputTokens: number, usageReports: number }} counts */
export function usageObserver(counts) {
  const decoder = new TextDecoder()
  let line = '',
    discard = false,
    reported = false
  function record() {
    if (!line.startsWith('data:')) return
    let event
    try {
      event = JSON.parse(line.slice(5))
    } catch {
      return
    }
    if (!['response.completed', 'response.incomplete'].includes(event?.type))
      return
    const { input_tokens, output_tokens } = event.response?.usage ?? {}
    if (
      ![input_tokens, output_tokens].every(
        (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0x7fffffff,
      )
    )
      return
    counts.inputTokens += input_tokens
    counts.outputTokens += output_tokens
    counts.usageReports++
    reported = true
  }
  return (/** @type {Uint8Array} */ bytes) => {
    if (reported) return
    const parts = decoder.decode(bytes, { stream: true }).split('\n')
    for (const [i, part] of parts.entries()) {
      if (!discard && line.length + part.length > 262144) discard = true
      if (!discard) line += part
      if (i === parts.length - 1) break
      if (!discard) record()
      line = ''
      discard = false
      if (reported) break
    }
  }
}
