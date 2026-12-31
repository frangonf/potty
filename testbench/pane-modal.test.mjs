// In-memory adapter harness. No application, vault, web server or clipboard.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { PLUGIN_FILES } from '../apps/obsidian/layout.mjs'
import { repo, runtime } from '../packaging/portable.mjs'
import { canvasHarness } from './canvas.mjs'
import { request, call } from './pane-fixture.ts'

const require = createRequire(import.meta.url)

function harness(t, packaged = false) {
  const base = realpathSync(mkdtempSync('/tmp/pt-canvas-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const plugin = join(base, 'plugin')
  const root = join(base, 'project')
  const excluded = join(base, 'excluded')
  mkdirSync(root)
  mkdirSync(excluded)
  for (const [source, dest] of PLUGIN_FILES)
    cpSync(join(runtime, source), join(plugin, dest))
  const bundle = join(plugin, 'bundle')
  symlinkSync(
    join(repo, 'packages/sidecar/node_modules'),
    join(bundle, 'sidecar/node_modules'),
  )
  mkdirSync(join(bundle, 'runtime'))
  writeFileSync(
    join(bundle, 'runtime/node'),
    '#!/bin/sh\nexec "' + process.execPath + '" "$@"\n',
    { mode: 0o700 },
  )
  function program(name, text) {
    const path = join(root, name)
    writeFileSync(
      path,
      '#!/bin/sh\nprintf %s "$TERMINAL_BROWSER_TERMINAL_SOCKET" > ' +
        name +
        ".socket\nprintf '%s\\n' '" +
        text +
        "'\nread -r end\n",
      { mode: 0o700 },
    )
    return path
  }
  const browser = program(
    'terminal-browser',
    'BROWSER\x1b_Ga=T,i=7,q=2,f=32,s=1,v=1,c=1,r=1,C=1;/wAA/w==\x1b\\',
  )
  const agent = program('agent', 'AGENT')
  const socket = join(root, 'agent.socket')
  const { doc, calls, context } = canvasHarness()
  context.createImageData = (w, h) => ({
    data: new Uint8ClampedArray(w * h * 4),
  })
  context.putImageData = ({ data }) =>
    calls.push({ op: 'upload', bytes: [...data] })
  context.drawImage = (_surface, ...region) =>
    calls.push({ op: 'draw', region })
  const make = doc.createElement
  doc.createElement = (tag) => {
    const node = make(tag)
    node.value = ''
    node.textContent = ''
    node.focus = () => {
      doc.activeElement = node
    }
    node.setAttribute = (key, value) => {
      node[key] = value
    }
    node.empty = () => node.replaceChildren()
    node.createEl = (name, options = {}) => {
      const child = doc.createElement(name)
      child.textContent = options.text ?? ''
      child.type = options.type
      node.append(child)
      return child
    }
    return node
  }
  let modal
  const messages = []
  class Modal {
    contentEl = doc.createElement('main')
    modalEl = doc.createElement('section')
    open() {
      modal = this
      this.onOpen()
    }
    close() {
      this.onClose?.()
    }
  }
  const commands = new Map()
  const owner = {
    binding: { plugin, vault: excluded },
    app: { vault: { adapter: { getBasePath: () => excluded } } },
    managerOptions: { guarded: false },
    addCommand({ id, callback }) {
      commands.set(id, callback)
    },
    manager: {
      open() {
        assert.fail('ordinary manager must remain untouched')
      },
    },
  }
  const source = packaged ? plugin : join(runtime, 'apps/obsidian')
  require(join(source, 'workspace.cjs')).install(
    owner,
    {
      Modal,
      Notice: class {
        constructor(m) {
          messages.push(m)
        }
      },
    },
    class {},
  )
  const open = commands.get('terminal-browser-panes')
  assert.equal(typeof open, 'function')
  t.after(() => modal?.close())
  function all(tag, node = modal.contentEl) {
    const children = node.children.flatMap((child) => all(tag, child))
    return node.tag === tag ? [node, ...children] : children
  }
  async function form() {
    await open()
    const inputs = all('input')
    const field = (label) => inputs.find((n) => n['aria-label'] === label)
    field('Project folder').value = root
    field('Terminal-browser executable').value = browser
    field('Agent arguments').value = JSON.stringify([agent])
    return {
      field,
      start: all('button').find((n) => n.textContent === 'Start private panes'),
      close: () => modal.close(),
    }
  }
  return {
    owner,
    root,
    browser,
    excluded,
    socket,
    all,
    form,
    calls,
    doc,
    messages,
  }
}

test('pane consent is per opening and rejects cancellation, simulated clicks, vault overlap and a stale view', async (t) => {
  const h = harness(t)
  const { field, start, close } = await h.form()
  assert.equal(existsSync(h.socket), false)
  await start.onclick({ isTrusted: true })
  assert.equal(existsSync(h.socket), false)
  field('Trust local programs').checked = true
  await start.onclick({ isTrusted: false })
  assert.equal(existsSync(h.socket), false)
  const alias = join(h.root, 'alias')
  symlinkSync(h.excluded, alias)
  const nestedAlias = join(h.excluded, 'outside')
  symlinkSync(h.root, nestedAlias)
  const marked = join(h.root, 'other')
  mkdirSync(join(marked, '.obsidian'), { recursive: true })
  const inside = join(marked, 'nested')
  mkdirSync(inside)
  for (const folder of [
    h.excluded,
    dirname(h.excluded),
    alias,
    nestedAlias,
    marked,
    inside,
  ]) {
    field('Project folder').value = folder
    await start.onclick({ isTrusted: true })
    assert.equal(existsSync(h.socket), false)
    assert.equal(h.all('canvas').length, 0)
  }
  field('Project folder').value = h.root
  close()
  await start.onclick({ isTrusted: true })
  assert.equal(existsSync(h.socket), false)
  const next = await h.form()
  assert.ok(!next.field('Trust local programs').checked)
  assert.ok(!next.field('Allow agent input').checked)
  assert.equal(h.all('canvas').length, 0)
})

test('closing a starting pane cannot leave a hidden agent or grant', async (t) => {
  const h = harness(t)
  const { field, start, close } = await h.form()
  field('Trust local programs').checked = true
  const pending = start.onclick({ isTrusted: true })
  close()
  await pending
  assert.equal(existsSync(h.socket), false)
  assert.equal(h.owner.paneModal, undefined)
})

function observer(h) {
  return async function until(check) {
    for (let i = 0; i < 200; i++) {
      if (check()) return
      await delay(15)
    }
    assert.fail('Expected a synthetic pane update. ' + h.messages.join(', '))
  }
}

test('the dialog grants agent input for one opening and revokes its socket on close', async (t) => {
  const h = harness(t)
  const until = observer(h)
  const { field, start, close } = await h.form()
  field('Trust local programs').checked = true
  field('Allow agent input').checked = true
  const args = field('Agent arguments')
  const original = args.value
  for (const invalid of ['[', '[]', '["relative"]', '[null]']) {
    args.value = invalid
    await start.onclick({ isTrusted: true })
    assert.equal(start.disabled, false)
    assert.equal(existsSync(h.socket), false)
  }
  args.value = original
  await start.onclick({ isTrusted: true })
  const displayed = (text) =>
    h.all('pre').some((p) => p.textContent.includes(text))
  await until(() => displayed('AGENT'))
  const path = readFileSync(h.socket, 'utf8')
  const rpc = (method, params) => call(path, request(method, params, h.root))
  const { pane } = await rpc('getCurrentPane', { tty: null, cwd: h.root })
  await rpc('sendText', { pane: pane.id, text: 'GRANTED' })
  await until(() => displayed('GRANTED'))
  close()
  await until(() => !existsSync(dirname(path)))
  await assert.rejects(rpc('sendText', { pane: pane.id, text: 'STALE' }))
  const next = await h.form()
  assert.equal(!!next.field('Allow agent input').checked, false)
})

test('the packaged pane dialog draws real split PTYs through the shared canvas and revokes both on close', async (t) => {
  const h = harness(t, true)
  const until = observer(h)
  const { field, start, close } = await h.form()
  field('Trust local programs').checked = true
  await start.onclick({ isTrusted: true })
  await until(() => h.all('pre').some((p) => p.textContent.includes('AGENT')))
  const path = readFileSync(h.socket, 'utf8')
  const rpc = (method, params) => call(path, request(method, params, h.root))
  const { pane: from } = await rpc('getCurrentPane', { tty: null, cwd: h.root })
  await assert.rejects(rpc('pasteKey', { pane: from.id }))
  const split = {
    from,
    direction: 'down',
    size: 0.4,
    tty: null,
    command: [h.browser, 'open', '--split-dir=down'],
  }
  const nested = join(h.root, 'nested')
  mkdirSync(join(nested, '.obsidian'), { recursive: true })
  await assert.rejects(call(path, request('split', split, nested)))
  assert.equal(h.all('canvas').length, 1)
  await rpc('split', split)
  await until(() => h.all('pre').some((p) => p.textContent.includes('BROWSER')))
  assert.equal(h.all('canvas').length, 2)
  await until(() => h.calls.some((c) => c.op === 'draw'))
  assert.deepEqual(
    h.calls.find((c) => c.op === 'upload').bytes,
    [255, 0, 0, 255],
  )
  assert.deepEqual(
    h.calls.find((c) => c.op === 'draw').region.slice(0, 4),
    [0, 0, 1, 1],
  )
  assert.ok(h.calls.some((c) => c.op === 'text' && c.text === 'B'))
  const [first, second] = h.all('textarea')
  assert.equal(h.doc.activeElement === second, true)
  await rpc('focusPane', { pane: from.id })
  assert.equal(h.doc.activeElement === first, true)
  close()
  await until(() => !existsSync(dirname(path)))
  await assert.rejects(rpc('listPanes', { tty: null }))
})
