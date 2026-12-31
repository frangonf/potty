import assert from 'node:assert/strict'
import { test } from 'node:test'
import { summarize } from './mutation-report.ts'

test('each mutation target needs real kills, including on the threshold', () => {
  const killed = { status: 'Killed' }
  const files = {
    strong: { mutants: Array(200).fill(killed) },
    edge: { mutants: [...Array(9).fill(killed), { status: 'Survived' }] },
    weak: {
      mutants: [
        ...Array(8).fill(killed),
        { status: 'Timeout' },
        { status: 'NoCoverage' },
      ],
    },
    empty: { mutants: [{ status: 'CompileError' }] },
    stalled: { mutants: [{ status: 'Timeout' }] },
  }
  const { failed, markdown } = summarize(
    files,
    [...Object.keys(files), 'missing'],
    90,
  )
  assert.deepEqual(failed, ['weak', 'empty', 'stalled', 'missing'])
  assert.match(markdown, /weak \| 90\.00% \| 80\.00% \| 8 \| 0 \| 1 \| 1 \| 0/)
  assert.match(markdown, /empty \| n\/a \| n\/a \| 0 \| 0 \| 0 \| 0 \| 1/)
})
