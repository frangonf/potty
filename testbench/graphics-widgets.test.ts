import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  inputKey,
  widgetKey,
  widgetShortcut,
  widgetStatus,
  widgetInput,
  type WidgetInput,
} from '../examples/graphics/input.ts'

test('typing is opt-in for the editor and never forwards browser navigation or general control chords', () => {
  for (const key of [
    'KeyA',
    'KeyZ',
    'ShiftRight',
    'Quote',
    'Home',
    'End',
    'Delete',
  ]) {
    assert.equal(widgetKey(key), true)
    assert.equal(inputKey(key), false)
  }
  for (const key of ['ArrowRight', 'Space', 'Digit2', 'Enter', 'Backspace'])
    assert.equal(widgetKey(key), true)
  for (const key of [
    'Tab',
    'Escape',
    'ControlLeft',
    'AltRight',
    'MetaLeft',
    'F12',
    'KeyAA',
    'keya',
  ])
    assert.equal(widgetKey(key), false)
  for (const key of ['KeyA', 'KeyF', 'KeyS', 'KeyY', 'KeyZ'])
    assert.equal(widgetShortcut(key), true)
  for (const key of [
    'KeyC',
    'KeyV',
    'KeyX',
    'KeyP',
    'KeyR',
    'KeyW',
    'KeyN',
    'Tab',
    'ShiftRight',
  ])
    assert.equal(widgetShortcut(key), false)
})

test('the widget frame protocol accepts bounded counts and never reflects document text', () => {
  assert.equal(
    widgetStatus('widgets:2:2:27:5:1:0'),
    'Document 2 · 2 open · 27 characters · 5 selected · Modified',
  )
  assert.equal(
    widgetStatus('widgets:1:1:0:0:0:1'),
    'Document 1 · 1 open · 0 characters · 0 selected · Saved · Dialog',
  )
  assert.equal(widgetStatus('widgets:0:0:0:0:0:0'), 'No documents open')
  assert.equal(
    widgetStatus('widgets:0:0:0:0:0:1'),
    'No documents open · Dialog',
  )
  for (const line of [
    'widgets:2:2:27:28:1:0',
    'widgets:1:1:1:0:0:2',
    'widgets:1:1:123456789012345:0:0:1',
    'widgets:1:1:2:0:0:0 personal text',
    'anything',
  ])
    assert.equal(widgetStatus(line), undefined)
})

test('editor bursts are paced and ordered, pointer motion coalesces, loss of focus clears pending actions', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls: WidgetInput[] = []
  const keys = widgetInput((event) => calls.push(event))
  const first = { type: 'key', code: 'KeyA', down: true } as const
  const last = { ...first, down: false }
  keys.send(first)
  keys.send(last)
  for (let i = 0; i < 200; i++)
    keys.send({ type: 'pointer', position: [i / 200, 0] })
  const press: WidgetInput = { type: 'pointer', position: [1, 0], down: true }
  keys.send(press)
  assert.deepEqual(calls, [first])
  for (let i = 0; i < 4; i++) t.mock.timers.tick(8)
  assert.deepEqual(calls, [
    first,
    last,
    { type: 'pointer', position: [199 / 200, 0] },
    press,
  ])
  keys.send(first)
  for (let i = 0; i < 128; i++) keys.send(last)
  assert.throws(() => keys.send(first), /input/)
  keys.release()
  t.mock.timers.tick(5000)
  assert.equal(calls.length, 5)
})
