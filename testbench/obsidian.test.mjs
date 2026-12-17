import assert from 'node:assert/strict'
import vm from 'node:vm'
import { test } from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  symlinkSync,
  readdirSync,
  cpSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { createFixture } from './fixture.mjs'
const require = createRequire(import.meta.url)
const { validateVault } = require('./obsidian/diagnostic.cjs')

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'potty-obsidian-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const f = createFixture(root)
  return { ...f, root }
}

test('accepts only the bound canonical vault and its original fixture identity', (t) => {
  const f = fixture(t)
  assert.equal(validateVault(f, f.vault), f.vault)
  const other = createFixture(f.root)
  assert.throws(() => validateVault(f, other.vault), /vault/i)
  writeFileSync(
    join(f.vault, '.potty-fixture.json'),
    JSON.stringify({ schemaVersion: 1, runId: 'wrong' }),
  )
  assert.throws(() => validateVault(f, f.vault), /identity/i)
})

test('deployment builds only a fresh marked vault and leaves plugins disabled', async (t) => {
  const { prepareObsidian } = await import('./obsidian/prepare.mjs')
  const f = fixture(t)
  const bundle = join(f.root, 'bundle')
  mkdirSync(join(bundle, 'runtime'), { recursive: true })
  mkdirSync(join(bundle, 'probes'))
  writeFileSync(join(bundle, 'runtime/node'), 'synthetic runtime')
  writeFileSync(join(bundle, 'probes/runtime.mjs'), 'synthetic probe')
  const prepared = prepareObsidian(f.root, bundle)
  assert.notEqual(prepared.vault, f.vault)
  for (const file of [
    'sidecar/session.mjs',
    'sidecar/worker.mjs',
    'sidecar/shell.mjs',
    'sidecar/context.cjs',
    'sidecar/manager.mjs',
    'sidecar/output.mjs',
    'protocol/wire.cjs',
  ])
    assert.ok(existsSync(join(prepared.plugin, 'bundle', file)))
  for (const file of [
    'terminal-client.cjs',
    'plugin.cjs',
    'settings.cjs',
    'product-entry.cjs',
  ])
    assert.ok(existsSync(join(prepared.plugin, file)), file)
  const plugin = join(prepared.vault, '.obsidian/plugins/potty-diagnostic')
  assert.equal(
    JSON.parse(readFileSync(join(plugin, 'manifest.json'))).id,
    'potty-diagnostic',
  )
  assert.deepEqual(
    JSON.parse(
      readFileSync(join(prepared.vault, '.obsidian/community-plugins.json')),
    ),
    [],
  )
  assert.equal(
    readFileSync(join(plugin, 'bundle/runtime/node'), 'utf8'),
    'synthetic runtime',
  )
  assert.equal(existsSync(join(f.vault, '.obsidian/plugins')), false)
})

test('deployment refuses external symlinks before creating any output', async (t) => {
  const { prepareObsidian } = await import('./obsidian/prepare.mjs')
  const f = fixture(t)
  const bundle = join(f.root, 'bundle')
  mkdirSync(bundle)
  symlinkSync(f.vault, join(bundle, 'escape'))
  const before = readdirSync(join(f.root, '.potty-dev'))
  assert.throws(() => prepareObsidian(f.root, bundle), /symlink/i)
  assert.deepEqual(readdirSync(join(f.root, '.potty-dev')), before)
})

test('runs a bounded diagnostic with test-owned environment and retains evidence', async (t) => {
  const { runDiagnostic } = require('./obsidian/diagnostic.cjs')
  const f = fixture(t)
  const plugin = join(f.vault, '.obsidian/plugins/potty-diagnostic')
  mkdirSync(join(plugin, 'bundle/runtime'), { recursive: true })
  mkdirSync(join(plugin, 'bundle/probes'))
  cpSync(process.execPath, join(plugin, 'bundle/runtime/node'))
  writeFileSync(
    join(plugin, 'bundle/probes/runtime.mjs'),
    `
    import assert from 'node:assert/strict'
    assert.equal(process.env.SSH_AUTH_SOCK, undefined)
    assert.equal(process.env.NODE_OPTIONS, undefined)
    assert.equal(process.env.HOME, ${JSON.stringify(join(f.directory, 'home'))})
    console.log(JSON.stringify({ok:true, pty:{exitCode:0,bytes:26}, snapshot:{visibleLines:[{text:'Potty café 界'}],cells:[{row:0,col:0,bold:true}]}}))
  `,
  )
  const result = await runDiagnostic({ ...f, plugin }, f.vault)
  assert.equal(result.status, 'passed')
  assert.equal(JSON.parse(readFileSync(result.reportPath)).probe.pty.bytes, 26)
  assert.ok(result.reportPath.startsWith(join(f.directory, 'reports') + '/'))
  writeFileSync(
    join(plugin, 'bundle/probes/runtime.mjs'),
    `console.log(JSON.stringify({ok:true,pty:{exitCode:0,bytes:26},snapshot:{visibleLines:[{text:123}],cells:{}}}))`,
  )
  assert.equal(
    (await runDiagnostic({ ...f, plugin }, f.vault)).status,
    'failed',
  )

  await assert.rejects(
    () => runDiagnostic({ ...f, plugin }, createFixture(f.root).vault),
    /vault/i,
  )
})

test('plugin refuses the wrong vault before registering commands or spawning anything', async (t) => {
  const { prepareObsidian } = await import('./obsidian/prepare.mjs')
  const f = fixture(t)
  const bundle = join(f.root, 'bundle')
  mkdirSync(join(bundle, 'runtime'), { recursive: true })
  mkdirSync(join(bundle, 'probes'))
  writeFileSync(join(bundle, 'runtime/node'), 'unused')
  writeFileSync(join(bundle, 'probes/runtime.mjs'), 'unused')
  const binding = prepareObsidian(f.root, bundle)
  let registered = 0
  const notices = []
  const sandbox = {
    module: { exports: {} },
    AbortController,
    console,
    require: (name) =>
      name === 'obsidian'
        ? {
            ItemView: class {},
            Plugin: class {
              registerView() {}
              addCommand() {
                registered++
              }
            },
            Notice: class {
              constructor(message) {
                notices.push(message)
              }
            },
          }
        : require(name),
  }
  vm.runInNewContext(
    readFileSync(join(binding.plugin, 'main.js'), 'utf8'),
    sandbox,
  )
  const plugin = new sandbox.module.exports()
  plugin.app = { vault: { adapter: { getBasePath: () => f.vault } } }
  await plugin.onload()
  assert.equal(registered, 0)
  assert.match(notices.join(' '), /vault/i)
})

test('explicit plugin command records failure evidence and supports unload cancellation', async (t) => {
  const { prepareObsidian } = await import('./obsidian/prepare.mjs')
  const f = fixture(t)
  const bundle = join(f.root, 'bundle')
  mkdirSync(join(bundle, 'runtime'), { recursive: true })
  mkdirSync(join(bundle, 'probes'))
  cpSync(process.execPath, join(bundle, 'runtime/node'))
  writeFileSync(
    join(bundle, 'probes/runtime.mjs'),
    'console.log("not JSON"); process.exitCode=1',
  )
  const binding = prepareObsidian(f.root, bundle)
  let command
  const notices = []
  const sandbox = {
    module: { exports: {} },
    AbortController,
    console,
    require: (name) =>
      name === 'obsidian'
        ? {
            ItemView: class {},
            PluginSettingTab: class {},
            Plugin: class {
              async loadData() {
                return null
              }
              addSettingTab() {}
              registerView() {}
              addCommand(value) {
                command = value
              }
            },
            Notice: class {
              constructor(message) {
                notices.push(message)
              }
            },
          }
        : require(name),
  }
  vm.runInNewContext(
    readFileSync(join(binding.plugin, 'main.js'), 'utf8'),
    sandbox,
  )
  const plugin = new sandbox.module.exports()
  plugin.app = { vault: { adapter: { getBasePath: () => binding.vault } } }
  await plugin.onload()
  assert.equal(readdirSync(join(binding.directory, 'reports')).length, 0)
  await command.callback()
  const reports = readdirSync(join(binding.directory, 'reports'))
  assert.equal(reports.length, 1)
  assert.equal(
    JSON.parse(readFileSync(join(binding.directory, 'reports', reports[0])))
      .status,
    'failed',
  )
  assert.match(notices.join(' '), /failed/)
  writeFileSync(
    join(binding.plugin, 'bundle/probes/runtime.mjs'),
    'setInterval(()=>{},1000)',
  )
  const pending = command.callback()
  plugin.onunload()
  await pending
  assert.equal(readdirSync(join(binding.directory, 'reports')).length, 2)
})

test('refuses a bundle containing the destination workspace', async (t) => {
  const { prepareObsidian } = await import('./obsidian/prepare.mjs')
  const f = fixture(t)
  assert.throws(() => prepareObsidian(f.root, f.root), /overlap/i)
})
