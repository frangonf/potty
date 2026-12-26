// Keep a one-to-one mapping between bytes and code units. A UTF-8 decoder
// would collapse distinct invalid byte sequences to the same replacement.
function row(bytes: Uint8Array, start: number) {
  if (start === bytes.length) return null
  const lf = bytes.indexOf(10, start)
  const end = lf < 0 ? bytes.length : lf + 1
  let result = ''
  for (let i = start; i < end; i += 8192)
    result += String.fromCharCode(...bytes.subarray(i, Math.min(end, i + 8192)))
  return result
}

export function firstMismatch(expected: Uint8Array, actual: Uint8Array) {
  let line = 1,
    start = 0
  for (let i = 0; i < Math.max(expected.length, actual.length); i++) {
    if (expected[i] !== actual[i])
      return {
        line,
        expected: row(expected, start),
        actual: row(actual, start),
      }
    if (expected[i] === 10) {
      line++
      start = i + 1
    }
  }
  return undefined
}
