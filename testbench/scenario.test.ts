import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Action, Event } from '../packages/session/src/index.ts'
import {
  scenarioRunner,
  type Scenario,
} from '../packages/session/src/scenario.ts'

const key = {
  type: 'key',
  action: 'press',
  code: 'ArrowDown',
  mods: 0,
} as const
const resize = { type: 'resize', rows: 12, cols: 40 } as const
const click = {
  type: 'mouse',
  action: 'press',
  x: 3,
  y: 2,
  button: 'left',
  mods: 0,
} as const
const scenario: Scenario = {
  ready: 'Ready',
  steps: [{ action: key, marker: 'Selected 2' }],
}
const channel = {
  sessionId: 'demo',
  readOnly: false,
  send: (_action: Action) => true,
}

function frame(sequence: number, text: string, cols = 80): Event {
  return {
    type: 'snapshot',
    sequence,
    sessionId: 'demo',
    snapshot: {
      cols,
      rows: 12,
      cursorRow: 0,
      cursorCol: 0,
      cursorVisible: false,
      isAltScreen: true,
      cells: [],
      visibleLines: [{ row: 0, text }],
    },
  }
}

test('actions wait for initial readiness, fresh markers and the requested grid', async () => {
  const runner = scenarioRunner()
  const sent: Action[] = []
  const steps = [
    ...scenario.steps,
    { action: resize, marker: 'Resized' },
    { action: click, marker: 'Opened' },
  ]
  const result = runner.run(
    {
      ...channel,
      send(action) {
        sent.push(action)
        if (action.type === 'key') {
          runner.receive(frame(1, 'Selected 2'))
          runner.receive(frame(2, 'Loading'))
          runner.receive(frame(3, 'Selected 2'))
        } else if (action.type === 'resize') {
          runner.receive(frame(4, 'Resized'))
          queueMicrotask(() => runner.receive(frame(5, 'Resized', 40)))
        } else runner.receive(frame(6, 'Opened', 40))
        return true
      },
    },
    { ready: 'Ready', steps },
  )
  assert.deepEqual(sent, [])
  runner.receive(frame(1, 'Ready · Selected 2'))
  const final = await result
  assert.deepEqual(sent, [key, resize, click])
  assert.equal(final.visibleLines[0]?.text, 'Opened')
  assert.equal(final.cols, 40)
})

test('old, duplicate and foreign snapshots cannot satisfy a post-input marker', async () => {
  const runner = scenarioRunner()
  runner.receive(frame(1, 'Ready · Selected 2'))
  await assert.rejects(
    runner.run(
      {
        ...channel,
        send() {
          runner.receive(frame(1, 'Selected 2'))
          const other = frame(2, 'Selected 2')
          if (other.type === 'snapshot')
            runner.receive({ ...other, sessionId: 'other' })
          return true
        },
      },
      scenario,
      { timeoutMs: 25 },
    ),
    /timed out/i,
  )
})

test('validate every step before sending any bytes and isolate subsequent caller edits', async () => {
  const runner = scenarioRunner()
  const sent: Action[] = []
  const connection = {
    ...channel,
    send(action: Action) {
      sent.push(action)
      runner.receive(frame(2, 'Selected 2'))
      return true
    },
  }
  runner.receive(frame(1, 'Ready'))
  for (const action of [
    { type: 'kill' },
    { type: 'input', text: 'raw' },
    { ...key, extra: 1 },
    { ...resize, cols: 999 },
    { ...click, x: -1 },
  ]) {
    await assert.rejects(
      runner.run(connection, {
        ready: 'Ready',
        steps: [...scenario.steps, { action, marker: 'unused' }],
      } as Scenario),
    )
  }
  for (const invalid of [
    { ...scenario, ready: ' ' },
    { ...scenario, steps: Array(1) },
    { ...scenario, steps: Array(1000).fill(scenario.steps[0]) },
    { ...scenario, steps: [{ action: key, marker: '' }] },
  ]) {
    await assert.rejects(runner.run(connection, invalid))
  }
  assert.deepEqual(sent, [])
  const mutable = structuredClone(scenario)
  const result = runner.run(connection, mutable)
  Object.assign(mutable.steps[0]!.action, { code: 'Enter' })
  await result
  assert.deepEqual(sent, [key])
})

test('abort, refusal, observation, concurrent runs and termination stop progression', async () => {
  const runner = scenarioRunner()
  const controller = new AbortController()
  const waiting = runner.run(channel, scenario, { signal: controller.signal })
  await assert.rejects(runner.run(channel, scenario), /already/i)
  controller.abort()
  await assert.rejects(waiting, { name: 'AbortError' })
  runner.receive(frame(1, 'Ready'))
  await assert.rejects(
    runner.run({ ...channel, readOnly: true }, scenario),
    /control/i,
  )
  await assert.rejects(
    runner.run({ ...channel, send: () => false }, scenario),
    /refused/i,
  )
  const pending = runner.run(channel, scenario)
  runner.receive({ type: 'exit', exitCode: 0 })
  await assert.rejects(pending, /ended/i)
})

test('cancellation at the first response prevents later inputs', async () => {
  const runner = scenarioRunner()
  const controller = new AbortController()
  const sent: Action[] = []
  runner.receive(frame(1, 'Ready'))
  const connection = {
    ...channel,
    send(action: Action) {
      sent.push(action)
      runner.receive(frame(2, 'Selected 2'))
      controller.abort()
      return true
    },
  }
  const plan = {
    ...scenario,
    steps: [...scenario.steps, { action: click, marker: 'Opened' }],
  }
  await assert.rejects(
    runner.run(connection, plan, { signal: controller.signal }),
    { name: 'AbortError' },
  )
  assert.deepEqual(sent, [key])
})

test('a concealed row cannot trigger a test action', async () => {
  const runner = scenarioRunner()
  const hidden = frame(1, 'Ready')
  assert.equal(hidden.type, 'snapshot')
  hidden.snapshot.cells.push({
    row: 0,
    col: 0,
    width: 1,
    text: 'R',
    invisible: true,
  })
  runner.receive(hidden)
  await assert.rejects(
    runner.run(
      { ...channel, send: () => assert.fail('premature input') },
      scenario,
      { timeoutMs: 25 },
    ),
    /timed out/i,
  )
})
