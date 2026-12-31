import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { Event } from '../packages/session/src/index.ts'
import { ptyFixture } from './pty-fixture.ts'

const apc = (s: string) => '\x1b_G' + s + '\x1b\\'
const red = '/wAA/w==',
  blue = 'AAD//w=='
const draw = apc('a=T,i=7,s=1,v=1,C=1;' + red)
const start = '\x1b[?2026h',
  end = '\x1b[?2026l'
async function screen(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  t.mock.method(performance, 'now', () => Date.now())
  const { provider, ptys } = ptyFixture(t)
  const events: Event[] = []
  const owner = await provider.open({}, (e) => events.push(e))
  const pty = ptys[0]!
  const sessionId = events.find((e) => e.type === 'ready')!.sessionId
  events.length = 0
  const send = async (text: string) => {
    pty.emit(text)
    await setImmediate()
  }
  const last = () => {
    const event = events.at(-1)
    assert.ok(event?.type === 'snapshot')
    return event.snapshot
  }
  return {
    owner,
    sessionId,
    provider,
    events,
    pty,
    last,
    send,
    tick: (ms: number) => t.mock.timers.tick(ms),
  }
}

test('synchronized output holds partial image and text together while the PTY gets immediate replies', async (t) => {
  const { events, send, tick, last, pty } = await screen(t)
  await send(start + 'partial' + draw + '\x1b[6n')
  assert.deepEqual(pty.writes, [apc('i=7;OK') + '\x1b[1;8R'])
  tick(90)
  assert.equal(events.length, 0)
  await send('-done' + apc('a=f,i=7,r=1,s=1,v=1;' + blue) + end)
  tick(32)
  assert.equal(events.length, 1)
  assert.equal(last().graphics!.images[0]!.tiles[0]!.rgba, blue)
  assert.equal(last().visibleLines[0]!.text, 'partial-done')
  tick(5000)
  assert.equal(events.length, 1)
})

test('an unfinished sync expires and a final snapshot precedes exit even during another hold', async (t) => {
  const { events, pty, send, tick, last } = await screen(t)
  await send(start + 'a')
  tick(235)
  assert.equal(events.length, 0)
  tick(40)
  assert.equal(last().visibleLines[0]!.text, 'a')
  await send(start + draw)
  tick(40)
  assert.equal(events.length, 1)
  pty.finish(0)
  await setImmediate()
  tick(1000)
  assert.deepEqual(
    events.map((e) => e.type),
    ['snapshot', 'snapshot', 'exit'],
  )
  events.pop()
  assert.equal(last().graphics!.images[0]!.tiles[0]!.rgba, red)
})

test('idle animations wake, defer to fresh output, and stop on hide or detach', async (t) => {
  const { send, tick, events, owner, provider, sessionId, last } =
    await screen(t)
  await send(
    draw + apc('a=f,i=7,s=1,v=1,z=500;' + blue) + apc('a=a,i=7,r=1,s=3,z=100'),
  )
  tick(16)
  assert.equal(last().graphics!.images[0]!.tiles[0]!.rgba, red)
  tick(90)
  assert.equal(last().graphics!.images[0]!.tiles[0]!.rgba, blue)
  await send('next')
  tick(16)
  assert.equal(last().visibleLines[0]!.text, 'next')
  owner.send({ type: 'resize', cols: 80, rows: 24, visible: false })
  tick(30)
  const count = events.length
  tick(2000)
  assert.equal(events.length, count)
  owner.send({ type: 'resize', cols: 80, rows: 24, visible: true })
  tick(30)
  assert.equal(events.length, count + 1)
  await owner.detach()
  tick(2000)
  assert.equal(events.length, count + 1)
  await provider.open({ sessionId }, (e) => events.push(e))
  assert.ok(last().graphics)
  tick(1000)
  assert.ok(events.length > count + 3)
})
