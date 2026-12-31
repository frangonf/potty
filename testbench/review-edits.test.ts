import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { filePatch } from '../packages/session/src/review-files.ts'

const encode = (value: string) => new TextEncoder().encode(value)
const patch = (a: string, b: string) =>
  filePatch('test.txt', encode(a), encode(b))
const numbered = (n: number) =>
  Array.from({ length: n }, (_, i) => 'line' + i + '\n')

test('focus separate edits with three unchanged lines per side and shifted line numbers', () => {
  const rows = numbered(10000)
  const next = [...rows]
  next.splice(9990, 1, 'last\n')
  next.splice(10, 0, 'extra\n')
  const output = patch(rows.join(''), next.join(''))
  assert.match(
    output,
    /@@ -8,6 \+8,7 @@\n line7\n line8\n line9\n\+extra\n line10\n line11\n line12\n/,
  )
  assert.match(output, /@@ -9988,7 \+9989,7 @@/)
  assert.match(output, /-line9990\n\+last\n/)
  assert.ok(output.length < 400)
  next.splice(16, 1, 'also\n')
  const merged = patch(rows.join(''), next.join(''))
  assert.equal(merged.match(/^@@ /gm)?.length, 2)
})

test('selections reject binary changes, invalid paths and oversized inputs', () => {
  const invalid = Uint8Array.of(0xff)
  assert.equal(filePatch('x', invalid, invalid), '')
  assert.throws(
    () => filePatch('test.png', invalid, encode('ok')),
    /test.png.*binary/i,
  )
  assert.throws(() => patch('x', '\0'), /binary/i)
  assert.throws(() => filePatch('../x', encode('a'), encode('a')))
  const large = new Uint8Array(1048577)
  assert.throws(() => filePatch('x', large, large), /1 MiB/)
})

test('bounded fallback trims unchanged edges and handles dense blank lines', () => {
  const common = numbered(20).join('')
  const output = patch(
    common + '\n'.repeat(32768) + common,
    common + 'x\n'.repeat(32768) + common,
  )
  assert.equal(output.match(/^@@ /gm)?.length, 1)
  assert.match(output, /@@ -18,32774 \+18,32774 @@/)
  assert.doesNotMatch(output, /line10\n/)
  assert.equal(output.match(/^-$/gm)?.length, 32768)
})

test('git apply reproduces exact bytes in both directions, including sparse and repeated lines', () => {
  const pairs: [string, string][] = [
    ['', '\n'],
    ['', 'no LF'],
    ['a\n', ''],
    ['\n', '\n\n'],
    ['a\n\nb\n', 'a\n\n\nb\n'],
    ['\ufeffa\r\nb\r\nc', '\ufeffx\r\nb\r\nc'],
    ['\ufeffa', 'b\n'],
    ['a', 'a\n'],
    ['a\n', 'a'],
    ['\n', '  \n\t\n'],
    ['ά\nこんにちは\n🪴', 'Δ\r\nこんにちは\n🌿'],
    ['1\r\n\r\n2\n3\r\n', '1\r\nnew\n\r\n2\n3\r\n'],
    ['a\nb\nc\nd\ne\n', 'x\na\nb\nc\nd\ne\nf'],
    ['same\n'.repeat(250), 'different\n'.repeat(250)],
    ['z'.repeat(40000), 'zz'],
  ]
  let seed = 43
  const pick = (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % limit
  }
  const words = ['', '', '+', '-', '@@', '⛄', '\ufeff', 'x', 'abc', '\r']
  for (let n = 0; n < 128; n++) {
    const text = Array.from(
      { length: 10 + pick(100) },
      () => words[pick(words.length)]!,
    )
    const next = [...text]
    for (let j = 0; j < 8; j++)
      next.splice(pick(next.length + 1), pick(4), words[pick(words.length)]!)
    pairs.push([text.join('\n'), next.join('\n')])
  }
  const cwd = mkdtempSync(join(tmpdir(), 'potty-patches-'))
  try {
    const name = (i: number) => 'fixture-' + i + '.txt'
    const input = pairs
      .map(([before, after], i) => {
        writeFileSync(join(cwd, name(i)), before)
        return filePatch(name(i), encode(before), encode(after))
      })
      .join('')
    for (const reverse of [false, true]) {
      const result = spawnSync(
        'git',
        ['apply', '--whitespace=nowarn', ...(reverse ? ['-R'] : [])],
        {
          cwd,
          input,
          encoding: 'utf8',
          env: {
            HOME: cwd,
            PATH: process.env.PATH,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CEILING_DIRECTORIES: dirname(cwd),
          },
        },
      )
      assert.equal(result.status, 0, result.stderr)
      for (const [i, pair] of pairs.entries())
        assert.deepEqual(
          readFileSync(join(cwd, name(i))),
          Buffer.from(pair[reverse ? 0 : 1]),
          name(i),
        )
    }
  } finally {
    rmSync(cwd, { force: true, recursive: true })
  }
})
