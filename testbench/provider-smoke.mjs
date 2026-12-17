// Default to a deterministic two-turn tool fixture. Live acceptance is a
// separate, explicit one-request run with a fixed prompt and no tools.
import { chromium } from 'playwright-core'
import { mkdtempSync, rmSync } from 'node:fs'
import assert from 'node:assert/strict'
import { serveDemo, readKey } from '../packaging/demo.mjs'
import { openaiResponses } from '../dist/runtime/packages/network/server.mjs'
const args = process.argv.slice(2)
const live = args[0] === '--live'
const single = live || args[0] === '--single'
if (single) args.shift()
const [image, codex, libcap, bwrap, requestedModel] = args
if (args.length !== (live ? 5 : 4))
  throw Error('Expect four trusted guest assets and a model only for --live')
if (!bwrap) throw Error('Supply ALPINE_EROFS CODEX_ARM64 LIBCAP_APK BWRAP_APK')
const model = live ? requestedModel : 'gpt-5.4-mini'
let calls = 0,
  toolPassed = false
const simulated = openaiResponses(
  { model, apiKey: 'synthetic-provider-only' },
  async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/responses')
    assert.equal(init.headers.Authorization, 'Bearer synthetic-provider-only')
    const data = JSON.parse(init.body)
    if (single) assert.deepEqual(data.tools, [])
    if (calls === 1) {
      const result = data.input.find(
        (item) => item.type === 'function_call_output',
      )
      toolPassed =
        result?.call_id === 'call_demo' &&
        result.output.includes('GUEST_PROOF') &&
        result.output.includes('exited with code 0')
    }
    const item =
      ++calls === 1 && !single
        ? {
            type: 'function_call',
            name: 'exec_command',
            call_id: 'call_demo',
            id: 'fc_test',
            status: 'completed',
            arguments: JSON.stringify({
              cmd: 'printf GUEST_PROOF',
              login: false,
            }),
          }
        : {
            type: 'message',
            role: 'assistant',
            id: 'msg_test',
            status: 'completed',
            content: [
              { type: 'output_text', text: 'POTTY_OK', annotations: [] },
            ],
          }
    const response = {
      id: 'resp_test',
      object: 'response',
      model: data.model,
      status: 'completed',
      output: [item],
      usage: { input_tokens: 17, output_tokens: 5, total_tokens: 22 },
    }
    const events = [
      {
        type: 'response.created',
        response: { ...response, status: 'in_progress', output: [] },
      },
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { ...item, status: 'in_progress', content: [] },
      },
      {
        type: 'response.output_text.delta',
        output_index: 0,
        item_id: item.id,
        content_index: 0,
        delta: 'POTTY_OK',
      },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response },
    ]
    if (calls === 1 && !single) events.splice(2, 1)
    return new Response(
      events
        .map(
          (e, i) =>
            'event: ' +
            e.type +
            '\ndata: ' +
            JSON.stringify({ ...e, sequence_number: i }) +
            '\n\n',
        )
        .join(''),
      { headers: { 'content-type': 'text/event-stream' } },
    )
  },
)
const provider = live
  ? openaiResponses({ model, apiKey: await readKey() })
  : simulated
const upstream = single
  ? (data, signal) =>
      provider({ ...data, tools: [], parallel_tool_calls: undefined }, signal)
  : provider
const home = mkdtempSync('/tmp/potty-provider-')
let browser, demo
try {
  demo = await serveDemo({
    image,
    codex,
    model,
    upstream,
    packages: [libcap, bwrap],
    port: 0,
    maxRequests: single ? 1 : 2,
  })
  const { origin, gateway } = demo
  const config = await (await fetch(origin + '/config.mjs')).text()
  assert.ok(
    !config.includes('synthetic-provider-only') &&
      !config.includes(gateway.network.token),
  )
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: ['--no-proxy-server'],
  })
  const page = await browser.newPage()
  const errors = [],
    unexpected = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => {
    if (new URL(r.request().url()).origin === origin) return r.continue()
    unexpected.push(r.request().resourceType())
    return r.abort()
  })
  await page.goto(origin)
  await page.locator('[name=pairing]').fill(gateway.network.token)
  await page.getByText('Connect browser guest', { exact: true }).click()
  const screen = page.locator('pre')
  try {
    await screen
      .filter({ hasText: 'potty$' })
      .waitFor({ state: 'attached', timeout: 180000 })
    console.log('Paired guest ready')
    await page.getByText('Run…', { exact: true }).click()
    const argv = [
      ...demo.argv,
      'exec',
      '--ephemeral',
      '--skip-git-repo-check',
      single
        ? 'Reply with exactly the word POTTY followed by an underscore followed by OK. No spaces or punctuation. Do not use any tools.'
        : 'Run the local check and report the result.',
    ]
    await page
      .getByLabel('Arguments')
      .fill(
        JSON.stringify([
          '/bin/sh',
          '-c',
          'exec "$@" </dev/null',
          'tool',
          ...argv,
        ]),
      )
    await page.getByRole('button', { name: 'Run', exact: true }).click()
    await page.locator('#jobs').getByText(/Exit /).waitFor({ timeout: 90000 })
    assert.match(await page.locator('#jobs').innerText(), /Exit 0/)
    assert.match(await screen.textContent(), /POTTY_OK/)
    if (!single) assert.equal(toolPassed, true)
    const expected = single ? 1 : 2
    assert.equal(gateway.stats().requests, expected)
    assert.equal(gateway.stats().usageReports, expected)
    if (!live) {
      assert.equal(calls, expected)
      assert.equal(gateway.stats().inputTokens, 17 * expected)
      assert.equal(gateway.stats().outputTokens, 5 * expected)
    }
    assert.equal(gateway.stats().failures, 0)
    assert.deepEqual(errors, [])
    assert.deepEqual(unexpected, [])
    console.log(
      live
        ? 'Live provider acceptance passed'
        : 'Synthetic provider acceptance passed',
      gateway.stats(),
    )
  } catch (e) {
    if (live) {
      console.error('Live check failed', gateway.stats())
      throw Error('Provider acceptance failed')
    }
    console.error(
      'Synthetic acceptance failed',
      calls,
      toolPassed,
      gateway.stats(),
      errors,
      (await page.locator('body').innerText()).slice(-800),
    )
    throw e
  }
} finally {
  await browser?.close()
  demo?.close()
  rmSync(home, { recursive: true, force: true })
}
