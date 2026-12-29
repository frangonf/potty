import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import {
  parseExample,
  readExample,
  matchingOutput,
} from '../examples/markdown/document.ts'

const sample = await readFile(
  new URL('../examples/markdown/queue.md', import.meta.url),
  'utf8',
)
const bytes = (text: string) => new TextEncoder().encode(text)

test('a document supplies reviewed labels only, with a fixed comparison against the exact output', () => {
  const example = parseExample(sample)
  assert.equal(example.input, 'triage\narchive\nbuild\n')
  assert.equal(example.expected, 'archive\nbuild\ntriage\n')
  assert.equal(
    matchingOutput(example, { exitCode: 0, stdout: bytes(example.expected) }),
    true,
  )
  for (const output of [
    'PASSED\n',
    example.expected.trimEnd(),
    example.input,
    example.expected + '\n',
  ])
    assert.equal(
      matchingOutput(example, { exitCode: 0, stdout: bytes(output) }),
      false,
    )
  assert.equal(
    matchingOutput(example, { exitCode: 1, stdout: bytes(example.expected) }),
    false,
  )
})

test('extra blocks, hidden characters, changed inputs or answers and shell syntax are rejected', () => {
  for (const changed of [
    sample.replace('potty-sort', 'sh'),
    sample.replace('potty-sort', 'potty-sort --host'),
    sample.replace('triage', 'private'),
    sample.replace('archive\nbuild\ntriage', 'archive\ntriage\nbuild'),
    sample.replaceAll('build', '$(id)'),
    sample.replaceAll('build', 'x;true'),
    sample.replaceAll('build', '-o'),
    sample.replaceAll('build', 'a/b'),
    sample.replaceAll('build', 'a\u202eb'),
    sample.replaceAll('build', 'x'.repeat(49)),
    sample.replaceAll('build', 'a\n'.repeat(33) + 'b'),
    sample.replaceAll('\n', '\r\n'),
    '\ufeff' + sample,
    sample + '\n```sh\necho PWN\n```\n',
    sample + sample,
  ])
    assert.throws(() => parseExample(changed), /Unsupported/)
})

test('oversized documents are rejected before reading; malformed UTF-8 is never repaired silently', async () => {
  const oversize = new File(['a'.repeat(8193)], 'example.md')
  oversize.arrayBuffer = async () => assert.fail('read oversized document')
  await assert.rejects(readExample(oversize), /8 KiB/)
  await assert.rejects(
    readExample(new File([Uint8Array.of(0xff)], 'example.md')),
  )
  assert.deepEqual(
    await readExample(new File([sample], 'example.md')),
    parseExample(sample),
  )
})
