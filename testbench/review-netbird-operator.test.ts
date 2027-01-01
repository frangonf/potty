import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { test, type TestContext } from 'node:test'
import {
  netBirdOperatorMain,
  type NetBirdSupervisor,
} from '../services/review-gateway/netbird-operator.ts'

const token = 'synthetic-only-token'
const managementOrigin = 'https://control.invalid'
const gatewayPeer = 'syntheticgateway'
const destinationPeer = 'syntheticbackend'
const gatewayAddress = '100.100.70.10'
const policyId = 'syntheticpolicy'
const address = '100.100.70.20'
type Event = Record<string, unknown>

function lab(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'netbird-operator-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = join(root, 'store')
  const directory = join(root, 'operator')
  for (const dir of [store, directory]) mkdirSync(dir, { mode: 0o700 })
  const binary = Buffer.from('synthetic private review')
  const metadata = JSON.stringify({
    version: 1,
    repository: 'test/notes',
    pr: 1,
    sha: 'a'.repeat(40),
    digest: hash('sha256', binary),
    bytes: binary.length,
    expiresAt: Date.now() + 120000,
    visibility: 'private',
  })
  const review = hash('sha256', metadata)
  const privateReview = join(store, review + '.json')
  writeFileSync(join(store, review + '.bin'), binary, { mode: 0o600 })
  writeFileSync(privateReview, metadata, { mode: 0o600 })
  const inventory = {
    version: 1,
    managementOrigin,
    gatewayPeer,
    gatewayAddress,
    destinationPeer,
    serviceId: 'staging-notes',
    repository: 'test/notes',
    store,
    expiresAt: Date.now() + 60000,
  }
  const policy = JSON.parse(
    readFileSync('examples/review-gateway/policy.json', 'utf8'),
  )
  policy.services[0].review = review
  function save() {
    for (const [file, value] of [
      ['inventory.json', inventory],
      ['policy.json', policy],
    ] as const)
      writeFileSync(join(directory, file), JSON.stringify(value), {
        mode: 0o600,
      })
  }
  save()
  const receipt = join(directory, 'receipt.json')
  const events: string[] = []
  const output: Event[] = []
  const input = new PassThrough()
  const stop = new AbortController()
  const fence = new AbortController()
  let armed = false
  let approval: string | undefined
  let remote: Record<string, unknown> | undefined
  const api: { failDelete?: boolean; wrongPort?: boolean } = {}
  const supervisor: NetBirdSupervisor = {
    managementOrigin,
    signal: stop.signal,
    token() {
      return token
    },
    async arm(scope, signal) {
      assert.ok(!signal.aborted)
      assert.equal(scope.gatewayPeer, gatewayPeer)
      assert.equal(scope.destinationPeer, destinationPeer)
      assert.equal(scope.gatewayAddress, gatewayAddress)
      assert.equal(scope.destinationAddress, address)
      assert.equal(scope.port, 8000)
      armed = true
      events.push('arm')
      approval = scope.approval
      return { approval, signal: fence.signal, expiresAt: scope.expiresAt }
    },
    block(fingerprint) {
      assert.equal(fingerprint, approval)
      armed = false
      events.push('block')
    },
    async send(request) {
      assert.equal(request.headers.get('authorization'), 'Token ' + token)
      const url = new URL(request.url)
      assert.equal(url.origin, managementOrigin)
      const call = request.method + ' ' + url.pathname
      events.push(call)
      switch (call) {
        case 'GET /api/peers':
          return Response.json([
            {
              id: gatewayPeer,
              ip: gatewayAddress,
              connected: true,
              login_expired: false,
              accessible_peers_count: remote?.enabled ? 1 : 0,
            },
            {
              id: destinationPeer,
              ip: address,
              connected: true,
              login_expired: false,
              accessible_peers_count: 0,
            },
          ])
        case 'GET /api/policies':
          return Response.json(remote ? [remote] : [])
        case 'POST /api/policies':
        case 'PUT /api/policies/' + policyId: {
          assert.ok(armed)
          const fields = (await request.json()) as Event
          assert.equal(fields.enabled, request.method === 'PUT')
          if (fields.enabled) {
            assert.equal(statSync(receipt).mode & 0o777, 0o600)
            const saved = readFileSync(receipt, 'utf8')
            assert.equal(JSON.parse(saved).policyId, policyId)
            for (const secret of [token, destinationPeer, gatewayPeer, address])
              assert(!saved.includes(secret))
          }
          remote = { ...fields, id: policyId }
          return Response.json(remote)
        }
        case 'GET /api/policies/' + policyId: {
          if (!remote) return new Response(null, { status: 404 })
          const copy = JSON.parse(JSON.stringify(remote))
          if (api.wrongPort) copy.rules[0].ports = ['9422']
          return Response.json(copy)
        }
        case 'DELETE /api/policies/' + policyId:
          assert(!armed)
          assert(existsSync(receipt))
          if (api.failDelete) throw Error(token)
          remote = undefined
          return new Response(null, { status: 204 })
        default:
          throw Error('Unexpected management operation')
      }
    },
  }
  const execute = (command: string, respond?: (event: Event) => void) =>
    netBirdOperatorMain(supervisor, {
      args: [command, directory],
      input,
      write(event) {
        output.push(event)
        queueMicrotask(() => respond?.(event))
      },
    })
  const confirm = (event: Event) => {
    if (event.event === 'approve')
      input.write(event.action + ' ' + event.approval + '\n')
  }
  t.after(() => {
    for (const secret of [
      token,
      destinationPeer,
      gatewayPeer,
      address,
      gatewayAddress,
      policyId,
      store,
      'reviewer-1',
    ])
      assert(!JSON.stringify(output).includes(secret))
    input.destroy()
  })
  return {
    root,
    directory,
    inventory,
    privateReview,
    policy,
    save,
    supervisor,
    receipt,
    stop,
    fence,
    execute,
    confirm,
    events,
    input,
    api,
    output,
  }
}

test('standalone plan reads protected inventory and private metadata offline, with no live default', (t) => {
  const { directory, root } = lab(t)
  const files = readdirSync(directory)
  for (const command of ['plan', 'run', 'cleanup', '--token']) {
    const child = spawnSync(
      process.execPath,
      ['services/review-gateway/netbird-operator.ts', command, directory],
      {
        env: { HOME: root, TMPDIR: root },
        encoding: 'utf8',
        timeout: 5000,
      },
    )
    assert.equal(child.status, command === 'plan' ? 0 : 1)
    assert.equal(child.stderr, '')
    const result = JSON.parse(child.stdout)
    assert.equal(result.event, command === 'plan' ? 'plan' : 'refused')
    assert.equal(result.approval, undefined)
    if (command === 'plan') assert.equal(result.port, 8000)
    for (const value of [gatewayAddress, destinationPeer, 'reviewer-1', root])
      assert(!child.stdout.includes(value))
  }
  assert.deepEqual(readdirSync(directory), files)
})

for (const signal of ['SIGTERM', 'SIGHUP'] as const)
  test(
    signal +
      ' revokes a real supervised CLI blocked on its first synthetic status read',
    { timeout: 6000 },
    async (t) => {
      const { root, directory } = lab(t)
      const program = join(root, 'trusted.mjs')
      const operator = new URL(
        '../services/review-gateway/netbird-operator.ts',
        import.meta.url,
      )
      writeFileSync(
        program,
        `
    import { netBirdOperatorMain } from '${operator.href}'
    process.exitCode = await netBirdOperatorMain({
      managementOrigin: 'https://control.invalid',
      signal: new AbortController().signal,
      token: () => 'synthetic-only-token',
      async arm({approval, expiresAt}) {
        return {approval, expiresAt, signal: new AbortController().signal}
      },
      block() { console.log('{"event":"blocked"}') },
      async send(req) {
        if (req.method !== 'GET') throw Error('Unexpected request')
        console.log('{"event":"started"}')
        return new Promise(() => {})
      },
    })
  `,
      )
      const child = spawn(process.execPath, [program, 'run', directory], {
        env: { HOME: root, TMPDIR: root },
        timeout: 5000,
        killSignal: 'SIGKILL',
      })
      t.after(() => {
        if (child.exitCode === null) child.kill('SIGKILL')
      })
      const exit = once(child, 'close')
      const output = []
      for await (const line of createInterface({ input: child.stdout })) {
        const event = JSON.parse(line)
        if (event.event === 'approve')
          child.stdin.write('run ' + event.approval + '\n')
        if (event.event === 'started') child.kill(signal)
        output.push(event.event)
      }
      assert.deepEqual(await exit, [1, null])
      assert.deepEqual(output, ['approve', 'started', 'blocked', 'refused'])
      assert(!existsSync(join(directory, 'operator.lock')))
    },
  )

test('insecure, linked, oversized, foreign or extra operator inputs fail before approval', async (t) => {
  for (const change of [
    'directory',
    'mode',
    'symlink',
    'hardlink',
    'large',
    'field',
    'origin',
    'policy',
    'withdrawn',
  ]) {
    const {
      directory,
      root,
      inventory,
      policy,
      privateReview,
      save,
      execute,
      output,
      events,
    } = lab(t)
    const file = join(directory, 'inventory.json')
    if (change === 'directory') chmodSync(directory, 0o755)
    if (change === 'mode') chmodSync(file, 0o644)
    if (change === 'hardlink') linkSync(file, join(root, 'other'))
    if (change === 'symlink') {
      const other = join(root, 'target')
      linkSync(file, other)
      unlinkSync(file)
      symlinkSync(other, file)
    }
    if (change === 'large') writeFileSync(file, ' '.repeat(1024 * 1024))
    if (change === 'field') {
      Object.assign(inventory, { token })
      save()
    }
    if (change === 'origin') {
      inventory.managementOrigin = 'https://other.invalid'
      save()
    }
    if (change === 'policy') {
      policy.services.push({ ...policy.services[0], id: 'other' })
      save()
    }
    if (change === 'withdrawn') unlinkSync(privateReview)
    assert.equal(await execute('run'), 1)
    assert.deepEqual(output, [{ event: 'refused' }])
    assert.deepEqual(events, [])
  }
})

test('exact approval and a live matching independent fence are mandatory', async (t) => {
  for (const attempt of [
    'wrong',
    'oversized',
    'closed',
    'withdrawn',
    'deadline',
    'fingerprint',
    'revoked',
  ]) {
    const {
      execute,
      confirm,
      input,
      supervisor,
      fence,
      privateReview,
      events,
    } = lab(t)
    const arm = supervisor.arm
    supervisor.arm = async (scope, signal) => {
      const result = await arm(scope, signal)
      if (attempt === 'deadline')
        return { ...result, expiresAt: result.expiresAt + 1 }
      if (attempt === 'fingerprint')
        return { ...result, approval: '0'.repeat(64) }
      if (attempt === 'revoked') fence.abort()
      return result
    }
    assert.equal(
      await execute('run', (event) => {
        if (event.event !== 'approve') return
        if (attempt === 'wrong') input.write('run ' + '0'.repeat(64) + '\n')
        else if (attempt === 'oversized') input.write('a'.repeat(5000))
        else if (attempt === 'closed') input.end()
        else {
          if (attempt === 'withdrawn') unlinkSync(privateReview)
          confirm(event)
        }
      }),
      1,
    )
    assert.deepEqual(
      events,
      ['deadline', 'fingerprint', 'revoked'].includes(attempt)
        ? ['arm', 'block']
        : [],
    )
  }
})

test(
  'operator loss during arm cancels immediately and a late grant is cut off again',
  { timeout: 3000 },
  async (t) => {
    const { stop, supervisor, execute, confirm, events } = lab(t)
    const held = Promise.withResolvers<void>()
    const arm = supervisor.arm
    supervisor.arm = async (scope, signal) => {
      const grant = await arm(scope, signal)
      stop.abort()
      await held.promise
      events.push('late')
      return grant
    }
    assert.equal(await execute('run', confirm), 1)
    assert.deepEqual(events, ['arm', 'block'])
    held.resolve()
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(events, ['arm', 'block', 'late', 'block'])
  },
)

test('a withdrawn private review cannot activate even during policy readback', async (t) => {
  const { supervisor, execute, confirm, privateReview, events, receipt } =
    lab(t)
  const send = supervisor.send!
  supervisor.send = async (request) => {
    const result = await send(request)
    if (
      request.url.endsWith('/policies') &&
      request.method === 'GET' &&
      existsSync(receipt)
    )
      unlinkSync(privateReview)
    return result
  }
  assert.equal(await execute('run', confirm), 2)
  assert(!events.some((call) => call.startsWith('PUT')))
  assert(events.some((call) => call.startsWith('DELETE')))
  assert.equal(await execute('cleanup', confirm), 0)
})

test('an absolute deadline also revokes unattended sessions', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout', 'setInterval'],
    now: 100000,
  })
  const { execute, confirm, events, receipt } = lab(t)
  assert.equal(
    await execute('run', (event) => {
      confirm(event)
      if (event.event === 'active') t.mock.timers.tick(60000)
    }),
    0,
  )
  assert.equal(events.at(-4), 'block')
  assert(!existsSync(receipt))
})

test('a late firewall decision cannot outlive its six-second preparation deadline', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const { execute, confirm, events, supervisor } = lab(t)
  const arm = supervisor.arm
  const delayed = Promise.withResolvers<void>()
  supervisor.arm = async (scope, signal) => {
    const grant = await arm(scope, signal)
    t.mock.timers.tick(6000)
    await delayed.promise
    assert(signal.aborted)
    return grant
  }
  assert.equal(await execute('run', confirm), 1)
  assert.deepEqual(events, ['arm', 'block'])
  delayed.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(events, ['arm', 'block', 'block'])
})

test('a failed local cutoff keeps the original receipt even after management removal', async (t) => {
  const { execute, confirm, events, receipt, input, supervisor } = lab(t)
  const block = supervisor.block
  supervisor.block = (approval) => {
    block(approval)
    throw Error(token)
  }
  assert.equal(
    await execute('run', (event) => {
      confirm(event)
      if (event.event === 'active') input.write('stop\n')
    }),
    2,
  )
  assert(existsSync(receipt))
  supervisor.block = block
  assert.equal(await execute('cleanup', confirm), 0)
  assert.equal(events.filter((item) => item.startsWith('DELETE')).length, 1)
  assert(!existsSync(receipt))
})

test(
  'active sessions serialize, block locally before remote cleanup and remove only the synced receipt',
  { timeout: 5000 },
  async (t) => {
    for (const mode of ['stop', 'disconnect', 'abort', 'withdrawal', 'fence']) {
      const {
        execute,
        confirm,
        receipt,
        input,
        stop,
        fence,
        privateReview,
        events,
        directory,
        output,
      } = lab(t)
      const active = Promise.withResolvers<void>()
      const session = execute('run', (event) => {
        confirm(event)
        if (event.event === 'active') active.resolve()
      })
      await active.promise
      assert(existsSync(receipt))
      assert.equal(await execute('run'), 1)
      assert.equal(await execute('cleanup'), 1)
      if (mode === 'stop') input.write('stop\n')
      if (mode === 'disconnect') input.end()
      if (mode === 'abort') stop.abort()
      if (mode === 'fence') fence.abort()
      if (mode === 'withdrawal') unlinkSync(privateReview)
      assert.equal(await session, 0)
      assert.equal(output.at(-1)?.event, 'removed')
      assert.deepEqual(events.slice(-4), [
        'block',
        'GET /api/policies/' + policyId,
        'DELETE /api/policies/' + policyId,
        'GET /api/policies/' + policyId,
      ])
      assert.deepEqual(readdirSync(directory).sort(), [
        'inventory.json',
        'policy.json',
      ])
    }
  },
)

test('uncertain deletion retains the receipt across restarts and cleanup needs its own decision and exact policy', async (t) => {
  const {
    execute,
    confirm,
    receipt,
    api,
    input,
    events,
    privateReview,
    output,
    directory,
  } = lab(t)
  api.failDelete = true
  assert.equal(
    await execute('run', (event) => {
      confirm(event)
      if (event.event === 'active') input.write('stop\n')
    }),
    2,
  )
  assert.equal(output.at(-1)?.event, 'manual-recovery')
  const original = readFileSync(receipt, 'utf8')
  const before = events.length
  assert.equal(await execute('run'), 1)
  unlinkSync(privateReview)
  unlinkSync(join(directory, 'inventory.json'))
  unlinkSync(join(directory, 'policy.json'))
  assert.equal(
    await execute('cleanup', (event) => {
      if (event.event === 'approve')
        input.write('cleanup ' + JSON.parse(original).approval + '\n')
    }),
    1,
  )
  assert.equal(events.length, before)
  api.failDelete = false
  api.wrongPort = true
  assert.equal(await execute('cleanup', confirm), 2)
  assert(!events.slice(before).some((call) => call.startsWith('DELETE')))
  assert.equal(readFileSync(receipt, 'utf8'), original)
  api.wrongPort = false
  assert.equal(await execute('cleanup', confirm), 0)
  assert(!existsSync(receipt))
  assert.equal(events.at(-2), 'DELETE /api/policies/' + policyId)
})
