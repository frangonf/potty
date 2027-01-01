import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspector, messages } from './soak-browser.ts'

test('DevTools diagnostics preserve the command envelope and change only recording', async () => {
  for (const mode of ['default', 'bounded', 'off'] as const) {
    const driver = inspector(mode)
    const command = {
      id: 4,
      sessionId: '/list',
      method: 'Network.enable',
      params: { maxPostDataSize: 16 },
    }
    const press = {
      id: 5,
      method: 'Input.dispatchKeyEvent',
      params: { key: 'x' },
    }
    assert.equal(driver.send(press), press)
    await assert.rejects(
      driver.begin(() => {}),
      /record/,
    )
    if (mode === 'bounded') {
      assert.deepEqual(driver.send(command), {
        ...command,
        params: {
          maxPostDataSize: 16,
          maxTotalBufferSize: 1048576,
          maxResourceBufferSize: 262144,
        },
      })
      assert.deepEqual(command.params, { maxPostDataSize: 16 })
    } else assert.equal(driver.send(command), command)
    assert.equal(
      driver.observe({ id: 4, sessionId: '/list', result: {} }),
      false,
    )
    for (const path of ['/list', '/other']) {
      assert.equal(
        driver.observe({
          method: 'Network.responseReceived',
          sessionId: path,
          params: {
            response: {
              url: 'http://localhost' + path + '?private=v',
              status: 200,
              headers: { test: 'private' },
            },
          },
        }),
        false,
      )
    }
    const sent: object[] = []
    await driver.begin((command) => {
      sent.push(command)
      assert.equal(
        driver.observe({ ...command, sessionId: 'unrelated', result: {} }),
        false,
      )
      assert.equal(driver.observe({ ...command, result: {} }), true)
    })
    const probe = {
      method: 'Network.responseReceived',
      sessionId: '/list',
      params: { response: { url: 'http://localhost/send' } },
    }
    if (mode === 'off') driver.verify()
    else assert.throws(() => driver.verify(), /recording/)
    assert.equal(driver.observe(probe), false)
    if (mode === 'off') assert.throws(() => driver.verify(), /recording/)
    else driver.verify()
    if (mode === 'off')
      assert.deepEqual(sent, [
        { id: -1, sessionId: '/list', method: 'Network.disable' },
      ])
    else assert.deepEqual(sent, [])
  }
})

test('bounded recording needs a successful enable reply for the measured page', async () => {
  for (const outcome of [
    'missing',
    'pending',
    'refused',
    'wrong session',
    'wrong request',
    'empty',
  ]) {
    const driver = inspector('bounded')
    const command = { id: 42, method: 'Network.enable', sessionId: 'page' }
    if (outcome !== 'missing') driver.send(command)
    if (outcome !== 'pending') {
      driver.observe({
        id: outcome === 'wrong request' ? 43 : 42,
        sessionId: outcome === 'wrong session' ? 'popup' : 'page',
        ...(outcome === 'refused'
          ? { error: { code: 1 } }
          : outcome === 'empty'
            ? {}
            : { result: {} }),
      })
    }
    driver.observe({
      method: 'Network.responseReceived',
      sessionId: 'page',
      params: { response: { url: 'http://localhost/list' } },
    })
    await assert.rejects(
      driver.begin(() => {}),
      /bounded recording/,
      outcome,
    )
  }
})

test('a refused recording change fails the diagnostic', async () => {
  const driver = inspector('off')
  driver.observe({
    method: 'Network.responseReceived',
    sessionId: 'page',
    params: { response: { url: 'http://localhost/list' } },
  })
  await assert.rejects(
    driver.begin((command) =>
      driver.observe({ ...command, error: { code: 1 } }),
    ),
    /refused/,
  )
})

test('the private pipe preserves partial and coalesced messages and refuses invalid frames', () => {
  const result: object[] = []
  const read = messages((message) => result.push(message))
  read('{"seq":"')
  read('é"}\0{"seq":2}\0{')
  read('}\0')
  assert.deepEqual(result, [{ seq: 'é' }, { seq: 2 }, {}])
  assert.throws(() => read('private\0'), /^Error: Invalid browser message$/)
})

test('optional display measurement leaves service workers unattached and preserves other targets', () => {
  const ordinary = inspector('default')
  const monitor = inspector('default', true)
  const command = {
    id: 17,
    sessionId: 'page',
    method: 'Target.setAutoAttach',
    params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
  }
  assert.equal(ordinary.send(command), command)
  const filter = [{ type: 'service_worker', exclude: true }]
  assert.deepEqual(monitor.send(command), {
    ...command,
    params: {
      ...command.params,
      filter: [
        ...filter,
        { type: 'browser', exclude: true },
        { type: 'tab', exclude: true },
        {},
      ],
    },
  })
  const custom = {
    ...command,
    params: { ...command.params, filter: [{ type: 'worker' }] },
  }
  assert.deepEqual(monitor.send(custom), {
    ...custom,
    params: { ...custom.params, filter: [...filter, ...custom.params.filter] },
  })
  const stop = { ...command, params: { ...command.params, autoAttach: false } }
  assert.equal(monitor.send(stop), stop)
})
