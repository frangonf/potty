import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  cpSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from 'node:fs'
import { createConnection } from 'node:net'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { prepareObsidian } from './obsidian/prepare.mjs'
const require = createRequire(import.meta.url)
const { VERSION } = require('../dist/runtime/packages/protocol/wire.cjs')
const {
  createSessionManager,
} = require('../dist/runtime/apps/obsidian/terminal-host.cjs')

function deployment(t) {
  const root = mkdtempSync(join(tmpdir(), 'potty-host-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bundle = join(root, 'bundle')
  mkdirSync(join(bundle, 'runtime'), { recursive: true })
  mkdirSync(join(bundle, 'probes'))
  cpSync(process.execPath, join(bundle, 'runtime/node'))
  writeFileSync(join(bundle, 'probes/runtime.mjs'), '')
  const binding = prepareObsidian(root, bundle)
  writeFileSync(
    join(binding.plugin, 'bundle/sidecar/session.mjs'),
    `
    import readline from 'node:readline'
    for await (const line of readline.createInterface({input:process.stdin})) {
      const m=JSON.parse(line)
      if(m.type==='hello')console.log(JSON.stringify({type:'ready',version:1,pid:process.pid,shell:{mode:m.profile.mode,executable:m.profile.executable||'/bin/bash',source:m.profile.executable?'override':'clean'}}))
      if(m.type==='input')console.log(JSON.stringify({type:'snapshot',snapshot:{cols:80,rows:24,visibleLines:[{row:0,text:m.text}],cells:[],cursorRow:0,cursorCol:0,cursorVisible:true,isAltScreen:false}}))
      if(m.type==='close')process.exit(0)
    }
  `,
  )
  return { root, binding }
}

async function wait(messages, predicate) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const found = messages.find(predicate)
    if (found) return found
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(
    'No matching host message: ' + JSON.stringify(messages).slice(-1000),
  )
}

test('host sends user settings and environment through controlled Node processes without leaking them to Node startup', async (t) => {
  const { binding } = deployment(t)
  writeFileSync(
    join(binding.plugin, 'bundle/sidecar/session.mjs'),
    `
    import readline from 'node:readline'
    let launch
    for await (const line of readline.createInterface({input:process.stdin})) {
      const m=JSON.parse(line)
      if(m.type==='hello') {
        launch=m
        if(process.env.NODE_OPTIONS || process.env.POTTY_TOKEN)process.exit(88)
        console.log(JSON.stringify({type:'ready',version:1,pid:process.pid,shell:{mode:m.profile.mode,executable:m.profile.executable||'/bin/bash',source:'override'}}))
      }
      if(m.type==='input')console.log(JSON.stringify({type:'snapshot',snapshot:{cols:80,rows:24,visibleLines:[{row:0,text:launch.environment.HOME+'|'+launch.environment.POTTY_TOKEN+'|'+launch.environment.NODE_OPTIONS}],cells:[],cursorRow:0,cursorCol:0,cursorVisible:true,isAltScreen:false}}))
      if(m.type==='close')process.exit(0)
    }
  `,
  )
  const manager = createSessionManager(binding, binding.vault, {
    guarded: false,
    environment: {
      HOME: join(binding.directory, 'home'),
      PATH: '/custom:/bin',
      POTTY_TOKEN: 'host-value',
      NODE_OPTIONS: '--potty-invalid-option',
    },
  })
  t.after(() => manager.close())
  const messages = []
  const session = await manager.open((m) => messages.push(m), undefined, {
    mode: 'user',
    executable: '/bin/bash',
  })
  const ready = messages.find((m) => m.type === 'ready')
  assert.equal(ready.shell.mode, 'user')
  assert.equal(ready.shell.executable, '/bin/bash')
  session.send({ type: 'input', text: 'inspect' })
  const snapshot = await wait(messages, (m) => m.type === 'snapshot')
  assert.equal(
    snapshot.snapshot.visibleLines[0].text,
    join(binding.directory, 'home') + '|host-value|--potty-invalid-option',
  )
})

test('a shell launch failure reaches the pane as an actionable error without silently starting another shell', async (t) => {
  const { binding } = deployment(t)
  writeFileSync(
    join(binding.plugin, 'bundle/sidecar/session.mjs'),
    `process.stdin.once('data',()=>{process.stderr.write('Shell executable is unavailable or not executable\\n');process.exitCode=1;process.stdin.destroy()})`,
  )
  const manager = createSessionManager(binding, binding.vault, {
    guarded: false,
    environment: { HOME: join(binding.directory, 'home') },
  })
  t.after(() => manager.close())
  await assert.rejects(
    manager.open(() => {}, undefined, {
      mode: 'user',
      executable: '/missing/shell',
    }),
    /unavailable or not executable/,
  )
})

test('host detaches and reconnects without replacing its sidecar or shell, then reaps both on stop', async (t) => {
  const { binding, root } = deployment(t)
  // A real broker and sockets, with only the native worker boundary doubled.
  const manager = createSessionManager(binding, binding.vault)
  t.after(() => manager.close())
  const messages = []
  const first = await manager.open((m) => messages.push(m))
  assert.ok(first.pid > 0)
  first.send({ type: 'input', text: 'real socket token' })
  assert.equal(
    (await wait(messages, (m) => m.type === 'snapshot')).snapshot
      .visibleLines[0].text,
    'real socket token',
  )
  await first.detach()
  assert.doesNotThrow(() => process.kill(first.pid, 0))
  const next = []
  const second = await manager.open((m) => next.push(m), first.id)
  assert.equal(second.pid, first.pid)
  assert.equal(second.id, first.id)
  await wait(next, (m) => m.type === 'snapshot')
  await manager.close()
  assert.throws(() => process.kill(second.pid, 0), { code: 'ESRCH' })
  assert.throws(() => process.kill(manager.pid, 0), { code: 'ESRCH' })
  assert.throws(() => createSessionManager(binding, root), /vault/)
})

test('closing and reopening a view reuses its session and plugin unload stops the manager', async (t) => {
  const { binding } = deployment(t)
  writeFileSync(
    join(binding.plugin, 'terminal-client.cjs'),
    `module.exports.mountTerminal = () => ({status(){},render(){},resize(){},focus(){},dispose(){this.disposed=true}})`,
  )
  const owner = { terminals: new Set() }
  const ItemView = class {
    constructor() {
      this.contentEl = {}
      this.app = { vault: { adapter: { getBasePath: () => binding.vault } } }
    }
  }
  const View = require('../dist/runtime/apps/obsidian/terminal-view.cjs')(
    binding,
    owner,
    ItemView,
  )
  const first = new View()
  t.after(async () => {
    await owner.manager?.close()
  })
  await first.onOpen()
  assert.ok(first.shellPid > 0, 'the view should attach to a shell')
  const id = first.session.id,
    pid = first.shellPid
  await first.onClose()
  assert.equal(first.screen.disposed, true)
  assert.equal(owner.terminals.size, 0)
  assert.doesNotThrow(() => process.kill(pid, 0))
  const second = new View()
  await second.onOpen()
  assert.equal(second.session.id, id)
  assert.equal(second.shellPid, pid)
  const Plugin = { terminals: owner.terminals, manager: owner.manager }
  const source = await import('node:fs').then(({ readFileSync }) =>
    readFileSync(join(binding.plugin, 'main.js'), 'utf8'),
  )
  const vm = await import('node:vm')
  const sandbox = {
    module: { exports: {} },
    require: (name) =>
      name === 'obsidian'
        ? { Plugin: class {}, Notice: class {}, ItemView }
        : require(name),
  }
  vm.runInNewContext(source, sandbox)
  sandbox.module.exports.prototype.onunload.call(Plugin)
  await owner.manager.closed
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

test('pane uses the selected profile only for new sessions and reports the attached shell after a settings change', async (t) => {
  const { binding } = deployment(t)
  writeFileSync(
    join(binding.plugin, 'terminal-client.cjs'),
    `module.exports.mountTerminal=()=>({messages:[],status(text){this.messages.push({text})},render(){},resize(){},focus(){},dispose(){}})`,
  )
  let profile = { mode: 'user', executable: '/bin/bash' }
  const owner = {
    terminals: new Set(),
    managerOptions: {
      guarded: false,
      environment: {
        HOME: join(binding.directory, 'home'),
        PATH: '/usr/bin:/bin',
      },
    },
    getShellProfile: () => profile,
  }
  const View = require('../dist/runtime/apps/obsidian/terminal-view.cjs')(
    binding,
    owner,
    class {
      constructor() {
        this.contentEl = {}
        this.app = { vault: { adapter: { getBasePath: () => binding.vault } } }
      }
    },
  )
  t.after(() => owner.manager?.close())
  const first = new View()
  await first.onOpen()
  assert.match(first.screen.messages[0].text, /User shell.*\/bin\/bash/)
  const pid = first.shellPid
  await first.onClose()
  profile = { mode: 'clean' }
  const second = new View()
  await second.onOpen()
  assert.equal(second.shellPid, pid)
  assert.match(second.screen.messages[0].text, /User shell/)
  second.session.send({ type: 'kill' })
  await wait(second.screen.messages, (m) => m.text.startsWith('Shell exited'))
  await second.onClose()
  const third = new View()
  await third.onOpen()
  assert.notEqual(third.shellPid, pid)
  assert.match(third.screen.messages[0].text, /Clean environment/)
})

test('closing a pane during startup does not create a second shell when it reopens', async (t) => {
  const { binding } = deployment(t)
  writeFileSync(
    join(binding.plugin, 'terminal-client.cjs'),
    `module.exports.mountTerminal = () => ({status(){},render(){},resize(){},focus(){},dispose(){}})`,
  )
  const owner = { terminals: new Set() }
  const View = require('../dist/runtime/apps/obsidian/terminal-view.cjs')(
    binding,
    owner,
    class {
      constructor() {
        this.contentEl = {}
        this.app = { vault: { adapter: { getBasePath: () => binding.vault } } }
      }
    },
  )
  t.after(() => owner.manager?.close())
  const first = new View()
  const opening = first.onOpen()
  await first.onClose()
  const second = new View()
  await Promise.all([opening, second.onOpen()])
  assert.ok(first.session && second.session)
  assert.equal(second.session.id, first.session.id)
  assert.equal(second.session.pid, first.session.pid)
})

test('shutdown rejects new work on already connected clients while workers are still closing', async (t) => {
  const { binding } = deployment(t)
  const worker = join(binding.plugin, 'bundle/sidecar/session.mjs')
  const stopping = join(binding.directory, 'reports/worker-closing')
  writeFileSync(
    worker,
    readFileSync(worker, 'utf8').replace(
      "if(m.type==='close')process.exit(0)",
      `if(m.type==='close'){(await import('node:fs')).writeFileSync(${JSON.stringify(stopping)}, 'closing'); setTimeout(()=>process.exit(0),400)}`,
    ),
  )
  const manager = createSessionManager(binding, binding.vault)
  t.after(() => manager.close())
  await manager.open(() => {})
  const socket = createConnection(join(binding.directory, 'ipc/sidecar.sock'))
  const messages = []
  let buffer = ''
  socket.setEncoding('utf8')
  socket.on('error', () => {})
  socket.on('data', (data) => {
    buffer += data
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      messages.push(JSON.parse(buffer.slice(0, end)))
      buffer = buffer.slice(end + 1)
    }
  })
  t.after(() => socket.destroy())
  await once(socket, 'connect')
  socket.write(
    JSON.stringify({
      type: 'hello',
      version: VERSION,
      vault: binding.vault,
      runId: binding.runId,
    }) + '\n',
  )
  await wait(messages, (m) => m.type === 'ready')
  const closing = manager.close()
  // Wait for the external worker to observe shutdown, not merely for the host to request it.
  for (let i = 0; i < 100 && !existsSync(stopping); i++)
    await new Promise((r) => setTimeout(r, 10))
  assert.ok(existsSync(stopping), 'the worker should have received shutdown')
  socket.write(JSON.stringify({ type: 'spawn', cols: 80, rows: 24 }) + '\n')
  await closing
  assert.equal(
    messages.some((m) => m.type === 'attached'),
    false,
    'shutdown must not start another session',
  )
})

test('a session list distinguishes independent live and detached tabs', async (t) => {
  const { binding } = deployment(t)
  const manager = createSessionManager(binding, binding.vault)
  t.after(() => manager.close())
  const one = await manager.open(() => {})
  const two = await manager.open(() => {})
  assert.notEqual(one.id, two.id)
  one.send({ type: 'rename', name: 'Build' })
  await one.detach()
  const sessions = await manager.list()
  assert.equal(sessions.find((s) => s.id === one.id).name, 'Build')
  assert.equal(sessions.find((s) => s.id === one.id).attached, false)
  assert.equal(sessions.find((s) => s.id === two.id).attached, true)
  assert.equal((await manager.open(() => {}, one.id)).pid, one.pid)
})

test('a second host discovers the same foreground broker and only explicit stop ends it', async (t) => {
  const { binding } = deployment(t)
  const options = {
    guarded: false,
    environment: { HOME: join(binding.directory, 'home') },
  }
  const first = createSessionManager(binding, binding.vault, options)
  t.after(() => first.close())
  const one = await first.open(() => {}, undefined, { mode: 'clean' })
  const second = createSessionManager(
    { ...binding, runId: 'different' },
    binding.vault,
    options,
  )
  assert.equal(second.pid, first.pid)
  assert.equal((await second.list())[0].id, one.id)
  await second.close()
  assert.equal((await first.list()).length, 1)
  const third = createSessionManager(
    { ...binding, runId: 'different' },
    binding.vault,
    options,
  )
  await third.stop()
  await first.closed
  assert.equal(existsSync(join(binding.directory, 'ipc/sidecar.sock')), false)
  assert.equal(existsSync(join(binding.directory, 'ipc/manager.json')), false)
})

test('incompatible and stale discovery metadata never trigger a new launch or cleanup', (t) => {
  const { binding } = deployment(t)
  const ipc = join(binding.directory, 'ipc')
  mkdirSync(ipc, { mode: 0o700 })
  const file = join(ipc, 'manager.json')
  const options = {
    guarded: false,
    environment: { HOME: join(binding.directory, 'home') },
  }
  for (const [version, error] of [
    [-1, /Incompatible/],
    [VERSION, /Stale/],
  ]) {
    writeFileSync(
      file,
      JSON.stringify({
        version,
        runId: binding.runId,
        pid: 1,
        persistent: true,
      }),
      { mode: 0o600 },
    )
    assert.throws(
      () => createSessionManager(binding, binding.vault, options),
      error,
    )
    assert.ok(existsSync(file))
  }
  assert.throws(
    () => createSessionManager(binding, binding.vault, { persistent: true }),
    /guarded/,
  )
})

test('Obsidian pane watches a busy browser session, then takes control after detach', async (t) => {
  const { binding } = deployment(t)
  writeFileSync(
    join(binding.plugin, 'terminal-client.cjs'),
    'module.exports.mountTerminal=(_,send)=>({send,status(text){this.label=text},render(){},resize(){},focus(){},dispose(){}})',
  )
  const manager = createSessionManager(binding, binding.vault)
  t.after(() => manager.close())
  const { serveWeb } = await import('../dist/runtime/apps/web/server.mjs')
  const { hostWorkspace } =
    await import('../dist/runtime/packages/session/index.mjs')
  const web = await serveWeb(manager, {
    root: binding.vault,
    profile: { mode: 'clean' },
  })
  t.after(() => web.close())
  const { origin } = new URL(web.url)
  const browser = hostWorkspace(web.url, (url, o) =>
    fetch(url, { ...o, headers: { ...o.headers, origin } }),
  )
  const lease = await browser.create(() => {})
  const owner = { manager, requests: new WeakMap(), terminals: new Set() }
  const View = require('../dist/runtime/apps/obsidian/terminal-view.cjs')(
    binding,
    owner,
    class {
      constructor() {
        this.leaf = {}
      }
    },
  )
  const view = new View()
  owner.requests.set(view.leaf, { id: lease.sessionId, observe: true })
  await view.onOpen()
  assert.match(view.screen.label, /Watching/)
  assert.equal(view.screen.send({ type: 'input', text: 'no' }), false)
  assert.equal((await manager.list())[0].observers, 1)
  await lease.detach()
  const pid = view.shellPid
  await view.takeControl()
  assert.equal(view.shellPid, pid)
  assert.equal(view.readOnly, false)
  assert.equal((await manager.list())[0].attached, true)
  await view.onClose()
  const again = await browser.attach(lease.sessionId, () => {})
  assert.equal(again.sessionId, lease.sessionId)
  await browser.dispose()
})
