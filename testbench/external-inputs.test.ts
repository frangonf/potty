import assert from 'node:assert/strict'
import test from 'node:test'
import wire from '../packages/protocol/src/wire.ts'
import { openaiResponses } from '../packages/network/src/openai.ts'

test('decoded frames must pass validation before access', () => {
  const seen: unknown[] = []
  const reader = wire.lineReader(1024, (frame) => {
    wire.validateRequest(frame)
    seen.push(frame.type)
  })
  const encode = (value: unknown) =>
    new TextEncoder().encode(JSON.stringify(value) + '\n')
  reader.write(
    encode({
      type: 'spawn',
      cols: 80,
      rows: 24,
      argv: ['/usr/bin/true'],
      capture: true,
    }),
  )
  for (const value of [
    null,
    [],
    { type: 'constructor' },
    { type: 'key', action: [], code: 'Enter', mods: 0 },
    { type: 'spawn', cols: 80, rows: 24, argv: [null] },
    { type: 'spawn', cols: 80, rows: 24, capture: true },
  ])
    assert.throws(() => reader.write(encode(value)))
  assert.deepEqual(seen, ['spawn'])
})

test('malformed nested provider input never reaches the transport', async () => {
  const post = openaiResponses(
    { apiKey: 'synthetic', model: 'test' },
    async () => assert.fail('unexpected external request'),
  )
  for (const change of [
    { input: [null] },
    { input: [{ type: 'message', content: [false] }] },
    { tools: [{ type: 'namespace', tools: [null] }] },
    { reasoning: ['invalid'] },
    { reasoning: { effort: 42 } },
  ]) {
    const result = await post(
      { model: 'test', input: 'ok', ...change },
      new AbortController().signal,
    )
    assert.equal(result.status, 403)
  }
})
