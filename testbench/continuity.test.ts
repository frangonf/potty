import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import runtime from '../dist/runtime/packages/sidecar/host.cjs'
import { serveWeb } from '../dist/runtime/apps/web/server.mjs'
import { projectClient } from '../dist/runtime/apps/web/client.mjs'
import { sessions } from '../dist/runtime/packages/session/index.mjs'
import type {
  Event,
  Provider,
  Workspace,
} from '../packages/session/src/index.ts'
import type { Manager } from '../packages/sidecar/src/types.ts'

const host = runtime as typeof import('../packages/sidecar/src/host.ts').default

type WireFrame = {
  channelId: string
  base: number | undefined
  firstScreenType: string | undefined
}

function createProject(t: TestContext) {
  const base = realpathSync(mkdtempSync('/tmp/pt-cont-'))
  const root = join(base, 'project')
  mkdirSync(root)
  const binding = host.projectBinding(root, { stateRoot: join(base, 'state') })
  const handles: Manager[] = []
  t.after(async () => {
    for (const handle of handles.reverse()) await handle.close()
    rmSync(base, { recursive: true, force: true })
  })
  function connect(existingOnly = false, runId?: string) {
    const manager = host.connectProject(binding, {
      cleanOnly: true,
      existingOnly,
      runId,
    })
    assert.ok(manager)
    handles.push(manager)
    return manager
  }
  return { root, binding, connect }
}

function attachClient(link: string) {
  const { origin, hash } = new URL(link)
  const token = hash.slice(1)
  const wireLog: WireFrame[] = []
  const seenChannels = new Set<string>()
  const client = projectClient(token, async (path, options) => {
    const response = await fetch(origin + path, {
      ...options,
      headers: { ...options?.headers, origin },
    })
    if (path !== '/next' || !response.ok) return response
    const body = JSON.parse(String(options?.body ?? '{}')) as {
      id: string
      base?: number
    }
    const payload = (await response.json()) as Array<{ type?: string }>
    if (!seenChannels.has(body.id)) {
      const screen = payload.find(
        (m) => m.type === 'snapshot' || m.type === 'rows',
      )
      if (screen) {
        seenChannels.add(body.id)
        wireLog.push({
          channelId: body.id,
          base: body.base,
          firstScreenType: screen.type,
        })
      }
    }
    return Response.json(payload)
  })
  const workspace: Workspace = sessions(client)
  const post = (path: string, data: object) =>
    fetch(origin + path, {
      method: 'POST',
      headers: {
        origin,
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
      },
      body: JSON.stringify(data),
    })
  return { origin, workspace, wireLog, post }
}

async function waitForLine(
  events: Event[],
  match: string,
  label: string,
): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (
      events.some(
        (event) =>
          event.type === 'snapshot' &&
          event.snapshot.visibleLines.some((line) => line.text.includes(match)),
      )
    )
      return
    await delay(25)
  }
  const latest = [...events]
    .reverse()
    .find((event) => event.type === 'snapshot')
  const tail =
    latest && latest.type === 'snapshot'
      ? latest.snapshot.visibleLines.map((line) => line.text).filter(Boolean)
      : []
  assert.fail(
    `Timed out waiting for ${label} (${match}): ${JSON.stringify(tail)}`,
  )
}

async function waitDetached(
  manager: Manager,
  sessionId: string,
  observers = 0,
) {
  for (let i = 0; i < 100; i++) {
    const session = (await manager.list()).find((s) => s.id === sessionId)
    if (session && !session.attached && session.observers === observers) return
    await delay(15)
  }
  assert.fail(
    `Session did not reach detached state with ${observers} observer(s)`,
  )
}

test(
  'ten control handoffs between two attach-only clients preserve shell state, enforce full initial frames and reject observer input',
  { timeout: 30000 },
  async (t) => {
    const { root, connect } = createProject(t)
    const manager = connect()

    const seededEvents: Event[] = []
    const seed = await manager.open(
      (event) => {
        if (event.type === 'snapshot') seededEvents.push(event)
      },
      undefined,
      { mode: 'clean' },
      { name: 'continuity' },
    )
    const sessionId = seed.id
    const shellPid = seed.pid
    await waitForLine(seededEvents, 'potty$', 'initial shell prompt')
    seed.send({
      type: 'input',
      text: 'n=0; printf \'\\nINIT_%s\\n\' "$$"\r',
    })
    await waitForLine(seededEvents, `INIT_${shellPid}`, 'initial counter seed')
    await seed.detach()
    await waitDetached(manager, sessionId)

    const handleA = connect(true, manager.runId)
    const handleB = connect(true, manager.runId)
    const gatewayA = await serveWeb(handleA, {
      root,
      profile: { mode: 'clean' },
      attachOnly: true,
      sessionId,
      host: 'remote-host',
      account: 'dev',
    })
    const gatewayB = await serveWeb(handleB, {
      root,
      profile: { mode: 'clean' },
      attachOnly: true,
      sessionId,
      host: 'remote-host',
      account: 'dev',
    })
    t.after(async () => {
      await gatewayA.close()
      await gatewayB.close()
    })

    const clientA = attachClient(gatewayA.url)
    const clientB = attachClient(gatewayB.url)
    t.after(async () => {
      await clientA.workspace.dispose()
      await clientB.workspace.dispose()
    })

    for (const peer of [clientA, clientB]) {
      assert.equal(new URL(peer.origin).hostname, '127.0.0.1')
      const overview = await peer.workspace.list()
      assert.equal(overview.attachOnly, true)
      assert.equal(overview.host, 'remote-host')
      assert.equal(overview.account, 'dev')
      assert.equal(overview.managerId, manager.runId)
      assert.equal(overview.pinnedSessionId, sessionId)
      assert.equal(overview.sessions.length, 1)
      assert.equal(overview.sessions[0]?.id, sessionId)
      assert.equal((await peer.post('/open', {})).status, 400)
    }

    const peers = [clientA, clientB] as const
    let watching: Awaited<ReturnType<Workspace['open']>> | undefined
    let transfers = 0
    // Turn 0 establishes initial control on client A; turns 1..10 perform ten
    // actual ownership transfers between client A and client B.
    for (let turn = 0; turn <= 10; turn++) {
      const controllerPeer = peers[turn % 2]!
      const observerPeer = peers[(turn + 1) % 2]!
      const controllerEvents: Event[] = []
      const observerEvents: Event[] = []

      // On every transfer (turns 1..10), the incoming owner stays connected as a
      // watcher across the previous controller's detach, confirms detached state,
      // then takes control before detaching its watcher stream (matching Take control).
      if (watching) {
        const current = await controllerPeer.workspace.list()
        assert.equal(current.sessions[0]?.attached, false)
        assert.equal(current.sessions[0]?.observers, 1)
        transfers++
      }

      const controller = await controllerPeer.workspace.open(
        { sessionId, managerId: manager.runId },
        (event) => controllerEvents.push(event),
      )
      assert.equal(controller.sessionId, sessionId)
      assert.equal(controller.readOnly, false)
      const ready = controllerEvents.find((event) => event.type === 'ready')
      assert.ok(ready && ready.type === 'ready')
      assert.equal(ready.pid, shellPid)

      // Wait for a fresh full initial snapshot on every transfer.
      await waitForLine(
        controllerEvents,
        turn === 0 ? `INIT_${shellPid}` : `TURN_${turn - 1}_${shellPid}`,
        `turn ${turn} controller initial frame`,
      )
      if (watching) {
        await watching.detach()
        watching = undefined
      }
      const controllerWire = controllerPeer.wireLog.find(
        (entry) => entry.channelId === controller.id,
      )
      assert.ok(controllerWire, `turn ${turn} recorded controller wire frame`)
      assert.equal(controllerWire.base, 0)
      assert.equal(controllerWire.firstScreenType, 'snapshot')

      // Never allow duplicate controllers while another device controls the shell.
      const duplicate = await observerPeer.post('/open', {
        sessionId,
        managerId: manager.runId,
      })
      assert.equal(duplicate.status, 400)
      assert.match(
        String(((await duplicate.json()) as { message?: string }).message),
        /already controlled/i,
      )

      const observer = await observerPeer.workspace.open(
        { sessionId, observe: true, managerId: manager.runId },
        (event) => observerEvents.push(event),
      )
      assert.equal(observer.readOnly, true)
      await waitForLine(
        observerEvents,
        turn === 0 ? `INIT_${shellPid}` : `TURN_${turn - 1}_${shellPid}`,
        `turn ${turn} observer initial frame`,
      )
      const observerWire = observerPeer.wireLog.find(
        (entry) => entry.channelId === observer.id,
      )
      assert.ok(observerWire, `turn ${turn} recorded observer wire frame`)
      assert.equal(observerWire.base, 0)
      assert.equal(observerWire.firstScreenType, 'snapshot')

      // Observer writes and resizes must be refused with zero effect.
      assert.equal(observer.send({ type: 'input', text: 'n=999\r' }), false)
      assert.equal(observer.send({ type: 'resize', cols: 40, rows: 12 }), false)
      assert.equal(
        (
          await observerPeer.post('/send', {
            id: observer.id,
            events: [{ type: 'input', text: 'n=999\r' }],
          })
        ).status,
        403,
      )
      assert.equal(
        (
          await observerPeer.post('/send', {
            id: observer.id,
            events: [{ type: 'resize', cols: 40, rows: 12 }],
          })
        ).status,
        403,
      )

      assert.equal(
        controller.send({
          type: 'input',
          text:
            turn === 0
              ? `printf '\\nTURN_0_%d\\n' "$$"\r`
              : `n=$((n+1)); printf '\\nTURN_%d_%d\\n' "$n" "$$"\r`,
        }),
        true,
      )
      const marker = `TURN_${turn}_${shellPid}`
      await waitForLine(controllerEvents, marker, `turn ${turn} controller`)
      await waitForLine(observerEvents, marker, `turn ${turn} observer`)

      // Controller releases control first while the watcher stays connected.
      await controller.detach()
      await waitDetached(manager, sessionId, 1)
      watching = observer
    }
    if (watching) await watching.detach()
    await waitDetached(manager, sessionId, 0)

    const finalSessions = await manager.list()
    assert.equal(transfers, 10)
    assert.equal(finalSessions.length, 1)
    assert.equal(finalSessions[0]?.id, sessionId)
    assert.equal(finalSessions[0]?.pid, shellPid)
    assert.equal(finalSessions[0]?.cols, 80)
    assert.equal(finalSessions[0]?.rows, 24)
    assert.equal(clientA.wireLog.length, 11)
    assert.equal(clientB.wireLog.length, 11)
  },
)

test(
  'dropping a connection during input discards queued input and never replays it on reconnect',
  { timeout: 20000 },
  async (t) => {
    const { root, connect } = createProject(t)
    const manager = connect()
    const seedEvents: Event[] = []
    const seed = await manager.open(
      (event) => {
        if (event.type === 'snapshot') seedEvents.push(event)
      },
      undefined,
      { mode: 'clean' },
      { name: 'drop-check' },
    )
    const sessionId = seed.id
    const shellPid = seed.pid
    await waitForLine(seedEvents, 'potty$', 'shell prompt')
    seed.send({
      type: 'input',
      text: 'count=0; printf \'\\nREADY_%s\\n\' "$$"\r',
    })
    await waitForLine(seedEvents, `READY_${shellPid}`, 'ready marker')
    await seed.detach()
    await waitDetached(manager, sessionId)

    const handle = connect(true, manager.runId)
    const gateway = await serveWeb(handle, {
      root,
      profile: { mode: 'clean' },
      attachOnly: true,
      sessionId,
    })
    t.after(() => gateway.close())

    const { origin, hash } = new URL(gateway.url)
    const token = hash.slice(1)

    // Case 1: drop occurs after the first /send reaches the gateway (uncertain delivery),
    // while a second input is queued client-side. The second input must be discarded and
    // neither command may replay automatically on reconnect.
    let sendCount = 0
    const dropped = Promise.withResolvers<string>()
    const flaky: Provider = projectClient(token, async (path, options) => {
      if (path === '/send') {
        sendCount++
        // Deliver the first batch to the gateway, then drop the reply to simulate
        // an uncertain mid-input disconnect while queued input awaits drain.
        await fetch(origin + path, {
          ...options,
          headers: { ...options?.headers, origin },
        })
        throw new Error('Tunnel dropped during input')
      }
      return fetch(origin + path, {
        ...options,
        headers: { ...options?.headers, origin },
      })
    })
    const events1: Event[] = []
    const conn = await flaky.open(
      { sessionId, managerId: manager.runId },
      (event) => {
        events1.push(event)
        if (event.type === 'error') dropped.resolve(event.message)
      },
    )
    await waitForLine(events1, `READY_${shellPid}`, 'pre-drop snapshot')
    assert.equal(
      conn.send({
        type: 'input',
        text: 'count=$((count+1)); printf \'\\nDELIVERED_%d\\n\' "$count"\r',
      }),
      true,
    )
    assert.equal(
      conn.send({
        type: 'input',
        text: 'count=$((count+1)); printf \'\\nQUEUED_MUST_NOT_RUN_%d\\n\' "$count"\r',
      }),
      true,
    )
    assert.match(await dropped.promise, /Tunnel dropped during input/)
    assert.equal(conn.send({ type: 'input', text: 'echo LATE\r' }), false)
    assert.equal(sendCount, 1)
    await waitDetached(manager, sessionId)

    // Reconnect on a fresh client, recheck identity, require a full frame, and confirm
    // count advanced exactly once (zero replay, queued input discarded).
    const recovered = attachClient(gateway.url)
    t.after(() => recovered.workspace.dispose())
    const overview = await recovered.workspace.list()
    assert.equal(overview.managerId, manager.runId)
    assert.equal(overview.sessions[0]?.attached, false)

    const events2: Event[] = []
    const resumed = await recovered.workspace.open(
      { sessionId, managerId: manager.runId },
      (event) => events2.push(event),
    )
    await waitForLine(events2, 'DELIVERED_1', 'fresh full snapshot after drop')
    assert.equal(recovered.wireLog[0]?.base, 0)
    assert.equal(recovered.wireLog[0]?.firstScreenType, 'snapshot')

    resumed.send({
      type: 'input',
      text: 'printf \'\\nCHECK_%d_%d\\n\' "$count" "$$"\r',
    })
    await waitForLine(events2, `CHECK_1_${shellPid}`, 'post-drop counter check')
    for (const event of events2) {
      if (event.type !== 'snapshot') continue
      for (const line of event.snapshot.visibleLines) {
        assert.doesNotMatch(line.text, /QUEUED_MUST_NOT_RUN|DELIVERED_2/)
      }
    }
    await resumed.detach()
  },
)

test(
  'stopping one gateway revokes only its link and replacing the manager blocks stale attachments',
  { timeout: 20000 },
  async (t) => {
    const { root, binding, connect } = createProject(t)
    const firstManager = connect()
    const seedEvents: Event[] = []
    const seed = await firstManager.open(
      (event) => {
        if (event.type === 'snapshot') seedEvents.push(event)
      },
      undefined,
      { mode: 'clean' },
      { name: 'revoke-check' },
    )
    const sessionId = seed.id
    const shellPid = seed.pid
    await waitForLine(seedEvents, 'potty$', 'shell prompt')
    await seed.detach()
    await waitDetached(firstManager, sessionId)

    const oldRunId = firstManager.runId
    const handleA = connect(true, oldRunId)
    const handleB = connect(true, oldRunId)
    const gatewayA = await serveWeb(handleA, {
      root,
      profile: { mode: 'clean' },
      attachOnly: true,
      sessionId,
    })
    const gatewayB = await serveWeb(handleB, {
      root,
      profile: { mode: 'clean' },
      attachOnly: true,
      sessionId,
    })
    t.after(async () => {
      await gatewayA.close()
      await gatewayB.close()
    })

    const clientA = attachClient(gatewayA.url)
    const clientB = attachClient(gatewayB.url)
    t.after(async () => {
      await clientA.workspace.dispose()
      await clientB.workspace.dispose()
    })

    // Revoke gateway A; its link can no longer reach the shell while gateway B keeps working.
    await gatewayA.close()
    await assert.rejects(clientA.workspace.list())

    const eventsB: Event[] = []
    const connB = await clientB.workspace.open(
      { sessionId, managerId: oldRunId },
      (event) => eventsB.push(event),
    )
    await waitForLine(eventsB, 'potty$', 'gateway B still reaches shell')
    connB.send({
      type: 'input',
      text: 'printf \'\\nSURVIVED_%s\\n\' "$$"\r',
    })
    await waitForLine(
      eventsB,
      `SURVIVED_${shellPid}`,
      'gateway B command output',
    )
    await connB.detach()
    await waitDetached(firstManager, sessionId)

    // Replace the foreground manager on the same project binding.
    await firstManager.close()
    const replacement = connect()
    await replacement.list()
    assert.notEqual(replacement.runId, oldRunId)

    // Stale gateway B and pinned reconnects must refuse the replaced manager
    // and never spawn a replacement shell.
    await assert.rejects(clientB.workspace.list(), /sidecar changed/i)
    const staleOpen = await clientB.post('/open', {
      sessionId,
      managerId: oldRunId,
    })
    assert.equal(staleOpen.status, 400)
    assert.match(
      String(((await staleOpen.json()) as { message?: string }).message),
      /sidecar changed/i,
    )
    assert.throws(
      () =>
        host.connectProject(binding, {
          cleanOnly: true,
          existingOnly: true,
          runId: oldRunId,
        }),
      /sidecar changed/i,
    )
    assert.deepEqual(await replacement.list(), [])
  },
)
