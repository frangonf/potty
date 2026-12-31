import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  tablet,
  calculatorKey,
  inputKey,
  resolution,
} from '../examples/graphics/input.ts'

test('tablet coordinates refer to the displayed pixels across scaling and capture', () => {
  const box = { left: 20, top: 40, width: 600, height: 400 }
  assert.deepEqual(tablet(box, 20, 40), [0, 0])
  assert.deepEqual(tablet(box, 320, 240), [0.5, 0.5])
  assert.deepEqual(tablet(box, 620, 440), [1, 1])
  assert.deepEqual(tablet(box, -5, 900), [0, 1])
  assert.equal(tablet({ ...box, width: 0 }, 120, 150), undefined)
  assert.equal(tablet(box, NaN, 10), undefined)
})

test('the guest receives only supported physical keys and bounded modes', () => {
  assert.equal(inputKey('ArrowDown'), true)
  assert.equal(inputKey('Digit3'), true)
  assert.equal(inputKey('Tab'), false)
  assert.equal(inputKey('Escape'), false)
  assert.equal(inputKey('MetaLeft'), false)
  assert.deepEqual(resolution('480'), { width: 480, height: 270 })
  assert.deepEqual(resolution('800'), { width: 800, height: 450 })
  assert.throws(() => resolution('65536'))
  assert.throws(() => resolution('480.0'))
})

test('calculator accepts arithmetic and editing keys without reserved navigation', () => {
  assert.equal(calculatorKey('*'), 'NumpadMultiply')
  assert.equal(calculatorKey('+'), 'NumpadAdd')
  assert.equal(calculatorKey('7'), 'Digit7')
  assert.equal(calculatorKey('='), 'Enter')
  assert.equal(calculatorKey('Shift'), undefined)
  assert.equal(calculatorKey('Tab'), undefined)
  for (const code of [
    'Digit8',
    'Digit9',
    'NumpadAdd',
    'NumpadMultiply',
    'NumpadDivide',
    'NumpadSubtract',
    'Period',
    'Backspace',
    'Enter',
  ])
    assert.equal(inputKey(code), true, code)
  for (const code of ['ControlLeft', 'ShiftRight', 'AltLeft', 'F11', 'KeyV'])
    assert.equal(inputKey(code), false, code)
})
