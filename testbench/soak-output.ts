// Use a single monotonic clock per phase, in the process receiving frames.
// Retain the longest gap even when output resumes before the final check.
export function watchOutput(startMs: number) {
  let previous = startMs
  let maxOutputGapMs = 0
  let outputSnapshots = 0

  function advance(now: number) {
    const gap = now - previous
    previous = now
    maxOutputGapMs = Math.max(maxOutputGapMs, gap >= 0 ? gap : Infinity)
  }

  return {
    frame(now: number) {
      advance(now)
      outputSnapshots++
    },
    finish(endMs: number) {
      advance(endMs)
      if (outputSnapshots < 2 || maxOutputGapMs > 10000)
        throw Error('Missing sustained output')
      return { outputSnapshots, maxOutputGapMs }
    },
  }
}
