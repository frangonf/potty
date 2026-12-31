// N observed snapshots divide the window into N + 1 gaps. The stored
// maximum must be large enough for those gaps to span the requested load.
// Phase endpoints use a clock rounded to the nearest millisecond.
export function coversOutput(
  snapshots: number,
  maxGapMs: unknown,
  seconds: number,
) {
  return (
    typeof maxGapMs === 'number' &&
    Number.isFinite(maxGapMs) &&
    maxGapMs <= 10000 &&
    (snapshots + 1) * maxGapMs >= seconds * 1000 - 1
  )
}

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
