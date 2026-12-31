import assert from 'node:assert/strict'
import { test } from 'node:test'
import { settled } from './settled.ts'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PottyPanel as runtimePanel } from '../dist/runtime/packages/react/index.mjs'
import * as runtime from '../dist/runtime/packages/session/index.mjs'
import type {
  Action,
  Event,
  Listener,
  OpenOptions,
  Provider,
  TerminalView,
} from '../packages/session/src/index.ts'

const { keyEvent, openTerminal, sessions } =
  runtime as typeof import('../packages/session/src/index.ts')
const PottyPanel =
  runtimePanel as typeof import('../packages/react/src/index.ts').PottyPanel

function fixture(readOnly = false, early?: Event, releasing?: Promise<void>) {
  const sessionId = crypto.randomUUID()
  const ready = {
    type: 'ready' as const,
    sessionId,
    name: 'fixture',
    pid: 7,
    readOnly,
    shell: { executable: '/bin/sh' },
  }
  const frame = (sequence: number) => ({
    type: 'snapshot' as const,
    sessionId,
    sequence,
    snapshot: {
      rows: 4,
      cols: 20,
      cursorRow: 0,
      cursorCol: 0,
      cursorVisible: true,
      isAltScreen: false,
      cells: [{ row: 0, col: 2, width: 2 as const, text: '界' }],
      visibleLines: [{ row: 0, text: '  界' }],
    },
  })
  const opened: OpenOptions[] = []
  const sent: Action[] = []
  let emit: Listener
  let detached = 0
  const provider: Provider = {
    async list() {
      return { project: 'demo', mode: 'test', sessions: [] }
    },
    async open(options, receive) {
      opened.push(options)
      emit = receive
      receive(ready)
      receive(frame(1))
      if (early) receive(early)
      return {
        id: 'temporary',
        send(input) {
          sent.push(input)
          return input.type !== 'paste'
        },
        async detach() {
          detached++
          await releasing
        },
      }
    },
  }
  const workspace = sessions(provider)
  // A custom Workspace can expose the channel directly, without sessions()
  // filtering late events, refusing input or making detach idempotent.
  const direct = {
    ...workspace,
    async open(options: OpenOptions, receive: Listener) {
      return { ...(await provider.open(options, receive)), sessionId, readOnly }
    },
  }
  return {
    workspace,
    direct,
    sessionId,
    ready,
    frame,
    opened,
    sent,
    emit: (event: Event) => emit(event),
    detached: () => detached,
  }
}

function listen(view: TerminalView) {
  const events: Event[] = []
  const stop = view.subscribe((event) => events.push(event))
  return { events, stop }
}

test('switching terminal renderers keeps one channel, current screen and ordered input', async () => {
  const f = fixture()
  const terminal = await openTerminal(f.workspace, { sessionId: f.sessionId })
  const custom = listen(terminal)
  assert.equal(terminal.sessionId, f.sessionId)
  assert.equal(terminal.readOnly, false)
  assert.deepEqual(custom.events, [f.ready, f.frame(1)])
  const key = keyEvent({ key: 'ArrowLeft', code: 'ArrowLeft' })!
  assert.ok(terminal.send(key))
  custom.stop()
  custom.stop()
  f.emit(f.frame(2))
  f.emit({ type: 'notice', message: 'transient' })
  f.emit(f.frame(3))
  const panel = listen(terminal)
  assert.deepEqual(panel.events, [f.ready, f.frame(3)])
  assert.deepEqual(custom.events, [f.ready, f.frame(1)])
  assert.equal(terminal.send({ type: 'paste', text: 'refused' }), false)
  assert.ok(terminal.send({ type: 'input', text: '文' }))
  assert.deepEqual(f.sent, [
    key,
    { type: 'paste', text: 'refused' },
    { type: 'input', text: '文' },
  ])
  assert.deepEqual(f.opened, [{ sessionId: f.sessionId }])
  assert.equal(f.detached(), 0)
  const closing = terminal.detach()
  assert.equal(terminal.send(key), false)
  f.emit(f.frame(4))
  assert.deepEqual(panel.events, [f.ready, f.frame(3)])
  assert.deepEqual(listen(terminal).events, [])
  await Promise.all([closing, terminal.detach()])
  assert.equal(f.detached(), 1)
})

test('a borrowed panel keeps the terminal handle out of its DOM attributes', async () => {
  const f = fixture()
  const terminal = await openTerminal(f.workspace)
  const output = renderToStaticMarkup(
    createElement(PottyPanel, { terminal, 'aria-label': 'Guest terminal' }),
  )
  assert.match(output, /aria-label="Guest terminal"/)
  assert.doesNotMatch(output, /terminal=|sessionId=|\[object Object\]/i)
  assert.throws(
    () =>
      renderToStaticMarkup(
        createElement(
          PottyPanel,
          // @ts-expect-error Borrowing cannot also open a second connection.
          { terminal, workspace: f.workspace, sessionId: f.sessionId },
        ),
      ),
    /terminal/i,
  )
  await terminal.detach()
})

test('a delayed handoff revokes input immediately and propagates release failure once', async () => {
  const release = Promise.withResolvers<void>()
  const f = fixture(false, undefined, release.promise)
  // Open must finish before the synthetic detach gate is released.
  const terminal = await settled(openTerminal(f.direct))
  terminal.subscribe((e) => {
    if (e.type === 'notice') void terminal.detach()
  })
  const sibling = listen(terminal)
  f.emit({ type: 'notice', message: 'release' })
  f.emit(f.frame(2))
  assert.deepEqual(sibling.events, [f.ready, f.frame(1)])
  const closing = terminal.detach()
  assert.equal(terminal.detach(), closing)
  assert.equal(terminal.send({ type: 'input', text: 'late' }), false)
  for (let i = 0; i < 9; i++) assert.deepEqual(listen(terminal).events, [])
  release.reject(Error('Uncertain handoff'))
  await settled(assert.rejects(closing, /Uncertain handoff/))
  assert.equal(terminal.detach(), closing)
  assert.equal(f.detached(), 1)
  assert.deepEqual(f.sent, [])
})

for (const mismatch of [
  'missing ready',
  'wrong channel',
  'wrong target',
  'wrong ready',
]) {
  test('release the attachment before rejecting ' + mismatch, async () => {
    const f = fixture()
    if (mismatch === 'wrong ready') f.ready.sessionId = crypto.randomUUID()
    const workspace = {
      ...f.direct,
      async open(options: OpenOptions, receive: Listener) {
        const channel = await f.direct.open(
          options,
          mismatch === 'missing ready' ? () => {} : receive,
        )
        return mismatch === 'wrong channel'
          ? { ...channel, sessionId: crypto.randomUUID() }
          : channel
      },
    }
    const options = {
      sessionId:
        mismatch === 'wrong target' ? crypto.randomUUID() : f.sessionId,
    }
    const pending = openTerminal(workspace, options)
    options.sessionId = f.sessionId
    await settled(assert.rejects(pending, /identity/))
    assert.equal(f.detached(), 1)
  })
}

test('each subscriber and the replay cache own independent event data', async () => {
  const f = fixture()
  const terminal = await openTerminal(f.workspace)
  terminal.subscribe((e) => {
    if (e.type === 'ready') e.shell!.executable = 'changed'
    if (e.type === 'snapshot') e.snapshot.cells[0]!.text = 'changed'
  })
  const second = listen(terminal)
  const update = f.frame(2)
  f.emit(update)
  assert.deepEqual(update, f.frame(2))
  update.snapshot.visibleLines[0]!.text = 'changed by provider'
  assert.deepEqual(second.events, [f.ready, f.frame(1), f.frame(2)])
  assert.deepEqual(listen(terminal).events, [f.ready, f.frame(2)])
  await terminal.detach()
})

test('reentrant delivery preserves frame order and respects immediate unsubscribe', async () => {
  const f = fixture()
  const terminal = await openTerminal(f.workspace)
  let other: ReturnType<typeof listen>
  terminal.subscribe((e) => {
    if (e.type === 'snapshot' && e.sequence === 2) {
      other.stop()
      f.emit(f.frame(3))
    }
  })
  other = listen(terminal)
  const active = listen(terminal)
  f.emit(f.frame(2))
  assert.deepEqual(other.events, [f.ready, f.frame(1)])
  assert.deepEqual(active.events, [f.ready, f.frame(1), f.frame(2), f.frame(3)])
  await terminal.detach()
})

test('a failed replay revokes its listener and detach during ready stops replay', async () => {
  const f = fixture()
  const terminal = await openTerminal(f.workspace)
  let calls = 0
  assert.throws(
    () =>
      terminal.subscribe(() => {
        calls++
        throw Error('failed renderer')
      }),
    /failed renderer/,
  )
  f.emit(f.frame(2))
  assert.equal(calls, 1)
  const events: Event[] = []
  terminal.subscribe((e) => {
    events.push(e)
    void terminal.detach()
  })
  assert.deepEqual(events, [f.ready])
  await terminal.detach()
  assert.equal(f.detached(), 1)
})

test('a failed live renderer is removed without interrupting sibling views', async (t) => {
  const log = t.mock.method(console, 'error', () => {})
  const f = fixture()
  const terminal = await openTerminal(f.workspace)
  let failures = 0
  terminal.subscribe((e) => {
    if (e.type === 'notice') {
      failures++
      throw Error(e.message)
    }
  })
  const sibling = listen(terminal)
  const notice = { type: 'notice' as const, message: 'private fixture text' }
  f.emit(notice)
  f.emit(notice)
  assert.equal(failures, 1)
  assert.equal(log.mock.callCount(), 1)
  const diagnostic = String(log.mock.calls[0]!.arguments)
  assert.match(diagnostic, /listener/i)
  assert.doesNotMatch(diagnostic, /private fixture text/)
  assert.deepEqual(sibling.events, [f.ready, f.frame(1), notice, notice])
  await terminal.detach()
})

test('an update during replay keeps only the newest pending screen before exit', async () => {
  const f = fixture()
  const terminal = await openTerminal(f.workspace)
  const events: Event[] = []
  const exit = { type: 'exit' as const, exitCode: 0 }
  const notice = { type: 'notice' as const, message: 'Paste refused' }
  terminal.subscribe((event) => {
    events.push(event)
    if (event.type === 'ready') {
      f.emit(f.frame(2))
      f.emit(notice)
      f.emit(f.frame(3))
      f.emit(exit)
    }
  })
  assert.deepEqual(events, [f.ready, f.frame(1), notice, f.frame(3), exit])
  assert.deepEqual(listen(terminal).events, [f.ready, f.frame(3), exit])
  await terminal.detach()
})

test('a queued exit revokes input immediately and preserves the last pre-exit frame', async () => {
  const f = fixture()
  const terminal = await openTerminal(f.direct)
  const events: Event[] = []
  const exit = { type: 'exit' as const, exitCode: 0 }
  let accepted: boolean | undefined
  terminal.subscribe((event) => {
    events.push(event)
    if (event.type === 'ready') {
      f.emit(f.frame(2))
      f.emit(exit)
      accepted = terminal.send({ type: 'input', text: 'late' })
      f.emit(f.frame(3))
    }
  })
  assert.equal(accepted, false)
  assert.deepEqual(f.sent, [])
  assert.deepEqual(events, [f.ready, f.frame(1), f.frame(2), exit])
  assert.deepEqual(listen(terminal).events, [f.ready, f.frame(2), exit])
  await terminal.detach()
})

test('one controller bounds live views while allowing replacements', async () => {
  const f = fixture()
  const handle = await openTerminal(f.workspace)
  // @ts-expect-error Plain JavaScript callers may supply a missing listener.
  assert.throws(() => handle.subscribe(null), /missing terminal listener/i)
  const stops = Array.from({ length: 8 }, () => handle.subscribe(() => {}))
  assert.throws(() => handle.subscribe(() => {}), /Too many/)
  stops[0]!()
  handle.subscribe(() => {})
  // Ended views no longer occupy live slots, even for one-shot replays.
  const error = { type: 'error' as const, message: 'disconnected' }
  f.emit(error)
  for (let i = 0; i < 9; i++)
    assert.deepEqual(listen(handle).events, [f.ready, f.frame(1), error])
  await handle.detach()
})

test('independent registrations of one function can be removed separately', async () => {
  const f = fixture()
  const terminal = await openTerminal(f.workspace)
  const events: Event[] = []
  const receive = (event: Event) => events.push(event)
  const first = terminal.subscribe(receive)
  const second = terminal.subscribe(receive)
  first()
  f.emit(f.frame(2))
  second()
  f.emit(f.frame(3))
  assert.deepEqual(events, [
    f.ready,
    f.frame(1),
    f.ready,
    f.frame(1),
    f.frame(2),
  ])
  await terminal.detach()
})

test('final frames and exit or error replay even if the program ended during open', async () => {
  for (const end of [
    { type: 'exit', exitCode: 7 },
    { type: 'error', message: 'closed' },
  ] as const) {
    const f = fixture(false, end)
    const terminal = await openTerminal(f.direct)
    assert.deepEqual(listen(terminal).events, [f.ready, f.frame(1), end])
    assert.equal(terminal.send({ type: 'focus', focused: true }), false)
    await terminal.detach()
  }
})

test('live exit ends input before callbacks and keeps the last screen for a late view', async () => {
  const f = fixture()
  const terminal = await openTerminal(f.direct)
  const end = { type: 'exit' as const, exitCode: 0 }
  const sends: boolean[] = []
  terminal.subscribe((e) => {
    if (e.type === 'exit')
      sends.push(terminal.send({ type: 'input', text: 'late' }))
  })
  const active = listen(terminal)
  f.emit(end)
  assert.deepEqual(sends, [false])
  assert.deepEqual(active.events, [f.ready, f.frame(1), end])
  assert.deepEqual(listen(terminal).events, active.events)
  await terminal.detach()
})

test('a read-only request, channel or ready event independently blocks renderer input', async () => {
  for (const restriction of ['request', 'channel', 'ready']) {
    const f = fixture(restriction === 'channel')
    f.ready.readOnly = restriction === 'ready'
    const options = {
      sessionId: f.sessionId,
      observe: restriction === 'request',
    }
    const pending = openTerminal(f.direct, options)
    options.observe = !options.observe
    const terminal = await pending
    assert.equal(terminal.readOnly, true)
    assert.deepEqual(listen(terminal).events[0], { ...f.ready, readOnly: true })
    assert.equal(terminal.send({ type: 'resize', cols: 40, rows: 8 }), false)
    assert.deepEqual(f.sent, [])
    await terminal.detach()
  }
})

test('terminal input cannot end or rename a session, including from JavaScript', async () => {
  const f = fixture()
  const terminal = await openTerminal(f.workspace)
  // @ts-expect-error Session administration is outside the renderer.
  assert.equal(terminal.send({ type: 'kill' }), false)
  // @ts-expect-error Session administration is outside the renderer.
  assert.equal(terminal.send({ type: 'rename', name: 'bad' }), false)
  assert.throws(
    () => terminal.send({ type: 'input', text: 'x'.repeat(16385) }),
    /size limit/,
  )
  assert.throws(
    () => terminal.send({ type: 'resize', cols: 241, rows: 4 }),
    /dimensions/,
  )
  assert.deepEqual(f.sent, [])
  await terminal.detach()
})

test('headless keys use the same modifier and composition rules as the canvas', () => {
  assert.deepEqual(keyEvent({ key: 'c', code: 'KeyC', ctrlKey: true }), {
    type: 'key',
    code: 'KeyC',
    mods: 2,
    action: 'press',
  })
  assert.deepEqual(
    keyEvent({ key: 'A', code: 'KeyA', shiftKey: true, repeat: true }),
    {
      type: 'key',
      code: 'KeyA',
      mods: 1,
      action: 'repeat',
      text: 'A',
    },
  )
  assert.equal(keyEvent({ key: 'Enter', isComposing: true }), null)
  assert.equal(keyEvent({ key: 'Enter', keyCode: 229 }), null)
})

test('subscribers share immutable image tiles while placement and cell copies stay independent', async () => {
  const f = fixture()
  const view = await openTerminal(f.direct)
  const frames: Extract<Event, { type: 'snapshot' }>[] = []
  for (let i = 0; i < 2; i++)
    view.subscribe((event) => {
      if (event.type === 'snapshot' && event.snapshot.graphics)
        frames.push(event)
    })
  const event = f.frame(2)
  f.emit({
    ...event,
    snapshot: {
      ...event.snapshot,
      graphics: {
        tileSize: 128,
        images: [
          {
            id: 15,
            width: 1,
            height: 1,
            tiles: [{ key: 1, rgba: '/wAA/w==' }],
          },
        ],
        placements: [
          {
            id: 15,
            width: 1,
            height: 1,
            x: 0,
            y: 0,
            sx: 0,
            sy: 0,
            sw: 1,
            sh: 1,
            z: -1,
          },
        ],
      },
    },
  })
  assert.equal(frames.length, 2)
  const [a, b] = frames.map((e) => e.snapshot.graphics!)
  const tile = a!.images[0]!.tiles[0]!
  assert.ok(Object.isFrozen(tile))
  assert.equal(tile, b!.images[0]!.tiles[0])
  a!.images.splice(0)
  a!.placements[0]!.x = 3
  assert.equal(b!.images.length, 1)
  assert.equal(b!.placements[0]!.x, 0)
  await view.detach()
})
