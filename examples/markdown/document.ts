const maximumBytes = 8192
const invalid = () =>
  Error('Unsupported example. Use the queue.md format and check both blocks.')

// This intentionally narrow grammar is the entire Markdown surface.
// A label contributes data to input.txt. No line becomes executable code.
export function parseExample(text: string) {
  if (
    typeof text !== 'string' ||
    text.length > maximumBytes ||
    /[^\x20-\x7e\n]/.test(text)
  )
    throw invalid()
  const [intro, input, label, expected, end, ...extra] = text.split('\n```')
  if (
    !intro ||
    !input ||
    label !== '\n\nExpected output\n' ||
    end !== '\n' ||
    extra.length
  )
    throw invalid()
  const [heading, blank, ...body] = intro.split('\n')
  if (
    !heading?.startsWith('# ') ||
    !heading.slice(2).trim() ||
    heading.length > 82 ||
    blank !== '' ||
    body.pop() !== '' ||
    !body.length ||
    body.some((line) => !line.trim() || line.length > 120 || line.includes('`'))
  )
    throw invalid()

  const lines = input.split('\n')
  if (
    lines.shift() !== 'potty-sort' ||
    !lines.length ||
    lines.length > 32 ||
    lines.some((line) => !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/.test(line))
  )
    throw invalid()
  const sorted = lines.toSorted().join('\n') + '\n'
  if (expected !== 'text\n' + sorted.slice(0, -1)) throw invalid()
  return {
    title: heading.slice(2),
    body: body.join('\n'),
    input: lines.join('\n') + '\n',
    expected: sorted,
  }
}

export type Example = ReturnType<typeof parseExample>

export async function readExample(file: File) {
  if (file.size > maximumBytes) throw Error('This document exceeds 8 KiB.')
  const source = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true,
  }).decode(await file.arrayBuffer())
  return parseExample(source)
}

export function matchingOutput(
  example: Example,
  result: { exitCode: number; stdout: Uint8Array },
) {
  const expected = new TextEncoder().encode(example.expected)
  return (
    result.exitCode === 0 &&
    result.stdout.length === expected.length &&
    expected.every((value, i) => result.stdout[i] === value)
  )
}
