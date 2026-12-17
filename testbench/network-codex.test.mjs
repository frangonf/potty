import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openaiResponses } from '../dist/runtime/packages/network/openai.mjs'
import { codexArgs } from '../dist/runtime/packages/network/codex.mjs'
const model = 'test-model'
test('Codex uses a guest-only Responses endpoint without web search or keys', () => {
  const args = codexArgs(model)
  assert.ok(args.some((s) => s.includes('http://127.0.0.1:8123/v1')))
  assert.ok(args.includes('web_search="disabled"'))
  assert.throws(() => codexArgs('--help'))
  assert.throws(() => codexArgs('bad model'))
})
test('provider pins destination and model, sets limits and discards untrusted controls', async () => {
  const apiKey = 'synthetic-key'
  const post = openaiResponses({ apiKey, model }, async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/responses')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers.Authorization, 'Bearer ' + apiKey)
    const data = JSON.parse(init.body)
    assert.deepEqual(data, {
      model,
      input: 'hello',
      tools: [{ type: 'function', name: 'local' }],
      stream: true,
      store: false,
      max_output_tokens: 4096,
    })
    return new Response('ok')
  })
  const result = await post({
    model,
    input: 'hello',
    store: true,
    tools: [{ type: 'function', name: 'local' }],
    service_tier: 'priority',
    max_output_tokens: 99999,
    metadata: { key: 'value' },
  })
  assert.equal(await result.text(), 'ok')
})
test('provider denies external resources, hosted tools and model switches', async () => {
  const post = openaiResponses({ apiKey: 'synthetic-key', model }, () =>
    assert.fail('unexpected request'),
  )
  for (const change of [
    { model: 'another' },
    { tools: [{ type: 'web_search' }] },
    { tools: [{ type: 'mcp' }] },
    { input: [{ type: 'item_reference', id: 'file' }] },
    {
      input: [
        { role: 'user', content: [{ type: 'input_file', file_id: 'file' }] },
      ],
    },
    {
      input: [
        {
          role: 'user',
          content: [{ type: 'input_image', image_url: 'https://test.invalid' }],
        },
      ],
    },
  ]) {
    assert.equal((await post({ model, input: 'hello', ...change })).status, 403)
  }
})
