import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canvasHarness } from './canvas.mjs'
import core from '../packages/client-core/src/terminal.ts'
import type { Snapshot, TerminalInput } from '../packages/protocol/src/index.ts'
import {
  guestLinks,
  guestLinkSpans,
  guestDisplay,
} from '../apps/review/src/tools.ts'

const services = { api: { port: 3000 }, vite: { port: 5173 } }
const url = 'http://localhost:3000/api/notes'
function snapshot(text: string, cols = 100): Snapshot {
  const lines = text.split('\n')
  return {
    cols,
    rows: lines.length + 1,
    cursorRow: 0,
    cursorCol: 0,
    cursorVisible: false,
    isAltScreen: false,
    visibleLines: lines.map((text, row) => ({ row, text })),
    cells: lines.flatMap((line, row) =>
      Array.from(line, (text, col) => ({ text, row, col, width: 1 as const })),
    ),
  }
}
test('An active guest port and an unambiguous canonical path are both required', () => {
  const text = [
    url + '?x=3',
    'http://127.0.0.1:5173',
    'http://[::1]:5173/',
    'http://localhost:51730',
    'http://localhost:3000/not/../__potty/index.html',
    'http://localhost:3000/__potty/',
    'http://localhost:3000/%2e%2e/x',
    'http://localhost:3000/%2fhost',
    'http://localhost:3000/a//b',
    'http://localhost:3000/potty-sw.js',
    'http://localhost:3000//example.org',
    'http://a@localhost:3000/',
    'http://localhost:3000@example.org/',
    'http://localhost:03000/',
    'http://localhost:3000.other.invalid/x',
    'http://localhost:3000/path#fragment',
    'http://localhost:3000/path\\other',
    'http://0.0.0.0:3000/path',
    'https://other.invalid:5173/x',
  ].join(' ')
  assert.deepEqual(guestLinks(text, services), [
    { service: 'api', port: 3000, path: '/api/notes?x=3' },
    { service: 'vite', port: 5173, path: '/' },
  ])
  assert.deepEqual(guestLinks(url, { vite: services.vite }), [])
})

test('Position links by painted cell columns, retain duplicates and refuse concealed or truncated tokens', () => {
  const snap = snapshot('xx ' + url + ' ' + url + '\n' + url + '\n' + url)
  snap.cells[0] = { row: 0, col: 0, width: 2, text: '界' }
  snap.cells[1] = { row: 0, col: 1, width: 0, text: '' }
  snap.cells.find((c) => c.row === 1 && c.col === 12)!.invisible = true
  snap.cells.find((c) => c.row === 2 && c.col === 10)!.text = 'e\u0301'
  assert.deepEqual(
    guestLinkSpans(snap, services).map(({ row, col, text }) => [
      row,
      col,
      text,
    ]),
    [
      [0, 3, url],
      [0, 4 + url.length, url],
    ],
  )
  assert.deepEqual(guestLinkSpans(snapshot(url, url.length), services), [])
  assert.deepEqual(
    guestLinkSpans({ ...snap, mouseTracking: true }, services),
    [],
  )
  assert.deepEqual(guestLinkSpans({ ...snap, isAltScreen: true }, services), [])
})

test('Leaving terminal focus is opt-in, one-shot and preserves ordinary guest keys', () => {
  const { doc } = canvasHarness()
  const host = doc.createElement('div')
  const sent: TerminalInput[] = []
  const screen = core.mountTerminal(host as unknown as HTMLElement, (event) => {
    sent.push(event)
  })
  type Node = {
    children: Node[]
    listeners: Record<string, (event?: unknown) => void>
    textContent: string
    style: { outline: string }
    ariaDescription: string | null
    ariaLive: string | null
    ariaKeyShortcuts: string | null
  }
  const root = (host as unknown as Node).children[0]!
  const input = root.children[1]!.children[1]!
  const footer = root.children[2]!
  function key(key: string, flags: object = {}) {
    let captured = false
    const event = {
      key,
      code: key,
      ...flags,
      preventDefault() {
        captured = true
      },
      stopPropagation() {},
    }
    input.listeners.keydown!(event)
    input.listeners.keyup!(event)
    return captured
  }
  const shortcut = { ctrlKey: true, shiftKey: true }
  const keys = () =>
    sent
      .splice(0)
      .flatMap((event) => (event.type === 'key' ? [event.code] : []))
  Object.assign(doc, { activeElement: input })
  input.listeners.focus!()
  assert.ok(key('F2', shortcut))
  assert.ok(key('Tab'))
  assert.deepEqual(keys(), ['F2', 'F2', 'Tab', 'Tab'])
  assert.doesNotMatch(footer.textContent, /F2/)
  screen.setTabExit(true)
  assert.match(root.style.outline, /solid/)
  assert.match(footer.textContent, /Ctrl\+Shift\+F2/)
  assert.match(input.ariaDescription!, /Shift\+Tab/)
  assert.equal(input.ariaKeyShortcuts, 'Control+Shift+F2')
  assert.equal(footer.ariaLive, 'polite')
  assert.ok(key('Tab'))
  assert.ok(key('Tab', { shiftKey: true }))
  assert.ok(key('Escape'))
  assert.deepEqual(keys(), ['Tab', 'Tab', 'Tab', 'Tab', 'Escape', 'Escape'])
  for (const shiftKey of [true, false]) {
    assert.ok(key('F2', shortcut))
    assert.ok(key('F2', { ...shortcut, repeat: true }))
    assert.match(footer.textContent, /Press Tab/)
    if (shiftKey) key('Shift')
    assert.equal(key('Tab', { shiftKey }), false)
    assert.deepEqual(keys(), [])
    assert.ok(key('Tab'))
    assert.deepEqual(keys(), ['Tab', 'Tab'])
  }
  key('F2', shortcut)
  key('Escape')
  assert.ok(key('Tab'))
  assert.deepEqual(keys(), ['Escape', 'Escape', 'Tab', 'Tab'])
  key('F2', shortcut)
  key('Control')
  key('Shift')
  key('F2', shortcut)
  assert.ok(key('Tab'))
  key('F2', { ...shortcut, isComposing: true })
  assert.ok(key('Tab'))
  key('F2', shortcut)
  input.listeners.blur!()
  assert.ok(!root.style.outline)
  input.listeners.focus!()
  assert.ok(key('Tab'))
  key('F2', shortcut)
  screen.setTabExit(false)
  assert.ok(!root.style.outline)
  assert.equal(input.ariaDescription, null)
  assert.equal(input.ariaKeyShortcuts, null)
  assert.equal(footer.ariaLive, null)
  assert.doesNotMatch(footer.textContent, /F2/)
  assert.ok(key('Tab'))
  screen.dispose()
})

test('Canvas activation requires a single unmodified primary click on a current visible span', () => {
  const { doc } = canvasHarness()
  const root = doc.createElement('div')
  const actions: TerminalInput[] = []
  const screen = core.mountTerminal(
    root as unknown as HTMLElement,
    (action) => {
      actions.push(action)
    },
  )
  type Node = {
    children: Node[]
    listeners: Record<string, (event: unknown) => void>
    title: string
    style: { cursor: string }
  }
  const canvas = (root as unknown as Node).children[0]!.children[1]!
    .children[0]!
  const fire = (type: string, extra: object = {}) =>
    canvas.listeners[type]!({
      type,
      button: 0,
      pointerId: 1,
      isPrimary: true,
      offsetX: 4,
      offsetY: 3,
      preventDefault() {},
      ...extra,
    })
  const snap = snapshot(url)
  let opened = 0
  const link = {
    row: 0,
    col: 0,
    text: url,
    title: 'Open guest',
    activate() {
      opened++
    },
  }
  screen.render(snap)
  fire('pointerdown')
  fire('pointerup')
  assert.equal(opened, 0)
  screen.setLinks([link])
  fire('pointermove')
  assert.equal(canvas.title, link.title)
  assert.equal(canvas.style.cursor, 'pointer')
  fire('pointerdown')
  fire('pointerup')
  assert.equal(opened, 1)
  fire('pointerdown', { pointerType: 'touch' })
  fire('pointerup', { pointerType: 'touch' })
  assert.equal(opened, 2)
  for (const flags of [
    { shiftKey: true },
    { metaKey: true },
    { ctrlKey: true },
    { altKey: true },
    { isPrimary: false },
    { button: 2 },
  ]) {
    fire('pointerdown', flags)
    fire('pointerup', flags)
  }
  fire('pointerdown')
  fire('pointercancel')
  fire('pointerdown')
  fire('pointerup', { pointerId: 2 })
  fire('pointerdown')
  fire('pointermove', { offsetX: 42 })
  fire('pointerup', { offsetX: 42 })
  assert.equal(screen.selection(), 'http:')
  fire('pointerdown')
  fire('pointermove', { offsetX: 42 })
  fire('pointerup')
  fire('pointerdown')
  screen.render(snap)
  fire('pointerup')
  const masked = snapshot(url)
  masked.cells[2]!.invisible = true
  screen.render(masked)
  fire('pointerdown')
  fire('pointerup')
  screen.render(snapshot(url.replace('3000', '4000')))
  fire('pointerdown')
  fire('pointerup')
  screen.render({ ...snap, mouseTracking: true })
  fire('pointerdown')
  fire('pointerup')
  assert.deepEqual(
    actions.map((action) => action.type),
    ['mouse', 'mouse'],
  )
  assert.equal(opened, 2)
  screen.dispose()
})

test('A replacement service never receives terminal preview traffic', async () => {
  const calls: string[] = []
  const signal = new AbortController().signal
  const env = {
    signal,
    async fetch() {
      throw Error('Must not call replacement')
    },
    async fetchGuest(request: Request, name: string) {
      calls.push(name + ' ' + request.url)
      return new Response('guest')
    },
    async webSocket(
      path: string,
      _protocols: string[],
      _channel: MessagePort,
      options?: { service?: string; signal?: AbortSignal },
    ) {
      assert.equal(options?.signal, signal)
      calls.push(options?.service + ' ' + path)
    },
  }
  const preview = guestDisplay(env, 'vite')
  assert.equal(preview.signal, signal)
  const response = await preview.fetch(
    new Request('http://localhost/api/notes'),
    'api',
  )
  assert.equal(await response.text(), 'guest')
  const { port1, port2 } = new MessageChannel()
  try {
    await preview.webSocket!('/__vite_hmr', [], port1, {
      service: 'api',
      signal,
    })
  } finally {
    port1.close()
    port2.close()
  }
  assert.deepEqual(calls, [
    'vite http://localhost/api/notes',
    'vite /__vite_hmr',
  ])
})
test('guest link underlines remain visible over search matches', () => {
  const { doc, calls } = canvasHarness()
  const host = doc.createElement('div')
  const screen = core.mountTerminal(host as unknown as HTMLElement, () => {})
  const root = (host as unknown as HTMLElement).children[0]!
  const search = root.children[3] as HTMLInputElement
  search.value = 'localhost'
  screen.render(snapshot(url))
  screen.setLinks([
    { row: 0, col: 0, text: url, title: 'Open guest', activate() {} },
  ])
  const rectangles = (
    calls as { op: string; h: number; color: string }[]
  ).filter((entry) => entry.op === 'rect')
  assert(rectangles.some((entry) => entry.color === 'rgba(254,182,32,0.28)'))
  assert.equal(
    rectangles.at(-1)?.h,
    1,
    'highlight must precede the thin underline',
  )
  screen.dispose()
})
