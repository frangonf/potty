import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  lstatSync,
  chmodSync,
  symlinkSync,
  realpathSync,
  readdirSync,
  existsSync,
  readFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { prepareObsidian } from './obsidian/prepare.mjs'
const require = createRequire(import.meta.url)
const createPlugin = require('../dist/runtime/apps/obsidian/plugin.cjs')
const {
  createProductBinding,
} = require('../dist/runtime/apps/obsidian/terminal-host.cjs')

type Entry = new (
  app: object,
  manifest: { id: string; dir: string },
) => { app: object; manifest: object; onload(): Promise<void>; marker?: string }
function api() {
  const rows: Setting[] = []
  class Control {
    options: Record<string, string>
    value = ''
    disabled = false
    change!: (value: string) => Promise<void>
    constructor() {
      this.options = {}
    }
    addOption(key: string, label: string) {
      this.options[key] = label
      return this
    }
    setValue(value: string) {
      this.value = value
      return this
    }
    setPlaceholder() {
      return this
    }
    setDisabled(value: boolean) {
      this.disabled = value
      return this
    }
    onChange(callback: Control['change']) {
      this.change = callback
      return this
    }
  }
  class Setting {
    name = ''
    control!: Control
    description = ''
    disabled = false
    constructor() {
      rows.push(this)
    }
    setName(value: string) {
      this.name = value
      return this
    }
    setDesc(value: string) {
      this.description = value
      return this
    }
    setDisabled(value: boolean) {
      this.disabled = value
      return this
    }
    addDropdown(callback: (control: Control) => void) {
      this.control = new Control()
      callback(this.control)
      return this
    }
    addText(callback: (control: Control) => void) {
      this.control = new Control()
      callback(this.control)
      return this
    }
  }
  return {
    rows,
    Plugin: class {
      commands: unknown[]
      tabs: unknown[]
      views: string[] = []
      saved?: unknown
      constructor() {
        this.commands = []
        this.tabs = []
      }
      async loadData() {
        return this.saved ?? null
      }
      async saveData(value: unknown) {
        this.saved = structuredClone(value)
      }
      addSettingTab(tab: unknown) {
        this.tabs.push(tab)
      }
      registerView(type: string) {
        this.views.push(type)
      }
      addCommand(command: unknown) {
        this.commands.push(command)
      }
    },
    ItemView: class {},
    Notice: class {
      constructor(message: string) {
        throw new Error(message)
      }
    },
    PluginSettingTab: class {
      containerEl: { empty(): void }
      constructor() {
        this.containerEl = {
          empty() {
            rows.length = 0
          },
        }
      }
    },
    Setting,
  }
}
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'potty-settings-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bundle = join(root, 'bundle')
  mkdirSync(join(bundle, 'runtime'), { recursive: true })
  mkdirSync(join(bundle, 'probes'))
  writeFileSync(join(bundle, 'runtime/node'), 'must not execute on load')
  writeFileSync(join(bundle, 'probes/runtime.mjs'), '')
  return prepareObsidian(root, bundle)
}

test('a guarded plugin ignores persisted user settings and cannot enable a personal shell through its controls', async (t) => {
  const binding = fixture(t)
  const obsidian = api()
  const Plugin = createPlugin(obsidian, { binding, guarded: true })
  const plugin = new Plugin()
  plugin.saved = { shellMode: 'user', shellExecutable: '/bin/zsh' }
  plugin.app = { vault: { adapter: { getBasePath: () => binding.vault } } }
  await plugin.onload()
  assert.deepEqual(plugin.getShellProfile(), { mode: 'clean' })
  plugin.tabs[0].display()
  assert.equal(obsidian.rows[0]!.control.disabled, true)
  assert.equal(obsidian.rows[1]!.control.disabled, true)
  await obsidian.rows[0]!.control.change('user')
  await obsidian.rows[1]!.control.change('/bin/zsh')
  assert.deepEqual(plugin.getShellProfile(), { mode: 'clean' })
  assert.equal(plugin.manager, undefined)
})

function stateRoot(t: TestContext) {
  // Keep the socket path short even with a long macOS TMPDIR.
  const root = realpathSync(mkdtempSync('/tmp/potty-st-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return join(root, 'potty')
}
const owner = (vault: string, dir = '.obsidian/plugins/potty-diagnostic') => ({
  manifest: { dir },
  app: { vault: { adapter: { getBasePath: () => vault } } },
})

test('the normal plugin binds its actual vault and keeps private state outside the vault', async (t) => {
  const f = fixture(t)
  rmSync(join(f.vault, '.potty-fixture.json'))
  const root = stateRoot(t)
  const obsidian = api()
  const Plugin = createPlugin(obsidian, { stateRoot: root })
  const plugin = new Plugin()
  plugin.manifest = { dir: '.obsidian/plugins/potty-diagnostic' }
  plugin.app = { vault: { adapter: { getBasePath: () => f.vault } } }
  await plugin.onload()
  assert.equal(plugin.binding.vault, f.vault)
  assert.equal(plugin.binding.plugin, f.plugin)
  assert.match(plugin.binding.directory, /\/vaults\/[0-9a-f]{16}$/)
  assert.equal(plugin.binding.directory.startsWith(root + '/'), true)
  assert.equal(plugin.binding.directory.startsWith(f.vault + '/'), false)
  assert.equal(existsSync(join(f.plugin, '.potty-state')), false)
  assert.deepEqual(plugin.getShellProfile(), { mode: 'user' })
  for (const path of [
    root,
    join(root, 'vaults'),
    ...['', 'home', 'tmp', 'config', 'cache', 'state', 'data'].map((name) =>
      join(plugin.binding.directory, name),
    ),
  ]) {
    const stat = lstatSync(path)
    assert.equal(stat.isDirectory(), true)
    assert.equal(stat.mode & 0o777, 0o700)
    assert.equal(stat.uid, process.getuid?.())
  }
  assert.equal(plugin.manager, undefined)
  assert.deepEqual(
    plugin.commands.map((c: { id: string }) => c.id),
    [
      'terminal-browser-panes',
      'stop-sidecar',
      'restart-sidecar',
      'new-terminal',
      'split-terminal',
      'switch-session',
      'rename-session',
      'end-session',
      'copy-selection',
      'find-text',
      'open-selection',
      'open-terminal',
    ],
  )
})

test('the normal and guarded plugins register distinct views so both can load in one vault', async (t) => {
  const binding = fixture(t)
  const views = []
  for (const options of [
    { binding, guarded: true },
    { stateRoot: stateRoot(t) },
  ]) {
    const Plugin = createPlugin(api(), options)
    const plugin = new Plugin()
    plugin.manifest = { dir: '.obsidian/plugins/potty-diagnostic' }
    plugin.app = { vault: { adapter: { getBasePath: () => binding.vault } } }
    await plugin.onload()
    views.push(plugin.views[0])
    assert.equal(plugin.viewType, plugin.views[0])
    assert.equal(
      plugin.commands.some(
        (c: { id: string }) => c.id === 'terminal-browser-panes',
      ),
      !options.guarded,
    )
  }
  assert.deepEqual(views, ['potty-test-terminal', 'potty-terminal'])
})

test('product state is stable per vault and plugin, and separate across them', (t) => {
  const first = fixture(t)
  const second = fixture(t)
  const root = stateRoot(t)
  const a = createProductBinding(owner(first.vault), { stateRoot: root })
  const again = createProductBinding(owner(first.vault), { stateRoot: root })
  const other = createProductBinding(owner(second.vault), { stateRoot: root })
  mkdirSync(join(first.vault, '.obsidian/plugins/potty'))
  const otherPlugin = createProductBinding(
    owner(first.vault, '.obsidian/plugins/potty'),
    { stateRoot: root },
  )
  assert.equal(again.directory, a.directory)
  assert.notEqual(again.runId, a.runId)
  assert.notEqual(other.directory, a.directory)
  assert.notEqual(otherPlugin.directory, a.directory)
  assert.equal(readdirSync(join(root, 'vaults')).length, 3)
})

test('product state refuses unsafe existing directories and socket paths that exceed the OS limit', (t) => {
  const f = fixture(t)
  const root = stateRoot(t)
  const binding = createProductBinding(owner(f.vault), { stateRoot: root })
  chmodSync(join(binding.directory, 'home'), 0o755)
  assert.throws(
    () => createProductBinding(owner(f.vault), { stateRoot: root }),
    /Unsafe state directory/,
  )
  const long = join(stateRoot(t), 'x'.repeat(80))
  assert.throws(
    () => createProductBinding(owner(f.vault), { stateRoot: long }),
    /socket path/i,
  )
  assert.throws(
    () => createProductBinding(owner(f.vault), { stateRoot: 'relative/potty' }),
    /state root/i,
  )
})

test('the default product state root follows XDG on every platform, never the vault', () => {
  const {
    defaultStateRoot,
  } = require('../dist/runtime/apps/obsidian/terminal-host.cjs')
  for (const home of ['/Users/u', '/home/u']) {
    assert.equal(
      defaultStateRoot({ home, env: {} }),
      home + '/.local/state/potty',
    )
    assert.equal(
      defaultStateRoot({ home, env: { XDG_STATE_HOME: '/srv/state' } }),
      '/srv/state/potty',
    )
    assert.equal(
      defaultStateRoot({ home, env: { XDG_STATE_HOME: 'relative' } }),
      home + '/.local/state/potty',
    )
  }
})

test('Obsidian settings default to user mode, persist overrides and mode changes, and do not start a shell on load', async (t) => {
  const binding = fixture(t)
  const obsidian = api()
  const Plugin = createPlugin(obsidian, { binding })
  const plugin = new Plugin()
  plugin.app = { vault: { adapter: { getBasePath: () => binding.vault } } }
  await plugin.onload()
  assert.deepEqual(plugin.getShellProfile(), { mode: 'user' })
  assert.equal(plugin.manager, undefined)
  assert.equal(plugin.tabs.length, 1)
  plugin.tabs[0].display()
  assert.deepEqual(obsidian.rows[0]!.control.options, {
    user: 'User shell',
    clean: 'Clean environment',
  })
  assert.equal(obsidian.rows[0]!.control.value, 'user')
  await obsidian.rows[1]!.control.change('/custom shell/zsh')
  assert.deepEqual(plugin.getShellProfile(), {
    mode: 'user',
    executable: '/custom shell/zsh',
  })
  await obsidian.rows[0]!.control.change('clean')
  assert.deepEqual(plugin.getShellProfile(), { mode: 'clean' })
  assert.equal(obsidian.rows[1]!.control.disabled, true)
  assert.deepEqual(plugin.saved, {
    shellMode: 'clean',
    shellExecutable: '/custom shell/zsh',
    fontFamily: '',
  })
  const reloaded = new Plugin()
  reloaded.app = plugin.app
  reloaded.saved = plugin.saved
  await reloaded.onload()
  assert.deepEqual(reloaded.getShellProfile(), { mode: 'clean' })
  reloaded.tabs[0].display()
  await obsidian.rows[0]!.control.change('user')
  assert.deepEqual(reloaded.getShellProfile(), {
    mode: 'user',
    executable: '/custom shell/zsh',
  })
  assert.equal(reloaded.manager, undefined)
})

test('the normal entry loads the way Obsidian evaluates main.js, without relative requires', async (t) => {
  const f = fixture(t)
  rmSync(join(f.vault, '.potty-fixture.json'))
  const obsidian = api()
  const source = readFileSync(join(f.plugin, 'product-entry.cjs'), 'utf8')
  const module: { exports: unknown } = { exports: {} }
  const obsidianRequire = (id: string) => {
    if (id === 'obsidian') return obsidian
    if (id.startsWith('.')) throw new Error("Cannot find module '" + id + "'")
    return require(id)
  }
  new Function('module', 'exports', 'require', source)(
    module,
    module.exports,
    obsidianRequire,
  )
  const app = { vault: { adapter: { getBasePath: () => f.vault } } }
  const plugin = new (module.exports as Entry)(app, {
    id: 'potty',
    dir: '.obsidian/plugins/potty-diagnostic',
  })
  assert.equal(plugin instanceof obsidian.Plugin, true)
  plugin.app = app
  plugin.manifest = { dir: '.obsidian/plugins/potty-diagnostic' }
  assert.equal(typeof plugin.onload, 'function')
  for (const dir of ['../outside', '/abs/path', '.obsidian/plugins/missing'])
    assert.throws(
      () => new (module.exports as Entry)(app, { id: 'potty', dir }),
      /plugin directory|ENOENT/i,
    )
})

test('reloading the normal entry picks up changed plugin files instead of cached modules', (t) => {
  const f = fixture(t)
  const source = readFileSync(join(f.plugin, 'product-entry.cjs'), 'utf8')
  const app = { vault: { adapter: { getBasePath: () => f.vault } } }
  const manifest = { id: 'potty', dir: '.obsidian/plugins/potty-diagnostic' }
  const load = () => {
    const obsidian = api()
    const module: { exports: unknown } = { exports: {} }
    // Like Obsidian's plugin require: a wrapper without a .cache property.
    const obsidianRequire = (id: string) =>
      id === 'obsidian' ? obsidian : require(id)
    new Function('module', 'exports', 'require', source)(
      module,
      module.exports,
      obsidianRequire,
    )
    return new (module.exports as Entry)(app, manifest)
  }
  assert.equal(load().marker, undefined)
  const path = join(f.plugin, 'plugin.cjs')
  writeFileSync(
    path,
    readFileSync(path, 'utf8').replace(
      'async onload() {',
      'marker = "reloaded"\n    async onload() {',
    ),
  )
  assert.equal(load().marker, 'reloaded')
})

test('without font detection, font family is a live text setting in both plugins and reaches open terminals', async (t) => {
  for (const guarded of [false, true]) {
    const binding = fixture(t)
    const obsidian = api()
    const Plugin = createPlugin(obsidian, { binding, guarded })
    const plugin = new Plugin()
    plugin.app = { vault: { adapter: { getBasePath: () => binding.vault } } }
    await plugin.onload()
    // Empty means Obsidian's own monospace font, which the test host does not have.
    await plugin.fontsReady
    assert.equal(plugin.fonts, null)
    assert.equal(plugin.settings.fontFamily, '')
    assert.equal(plugin.getFontFamily(), '')
    const applied: string[] = []
    plugin.terminals.add({
      screen: { setFont: (f: string) => applied.push(f) },
    })
    plugin.terminals.add({ screen: null })
    plugin.tabs[0].display()
    const row = obsidian.rows.find((r) => r.name === 'Font family')
    assert.ok(row, 'font family setting is shown')
    assert.notEqual(row.control.disabled, true)
    await row.control.change('FiraCode Nerd Font Mono')
    assert.deepEqual(applied, ['FiraCode Nerd Font Mono'])
    assert.equal(plugin.saved.fontFamily, 'FiraCode Nerd Font Mono')
    assert.equal(plugin.getFontFamily(), 'FiraCode Nerd Font Mono')
    if (guarded) assert.deepEqual(plugin.getShellProfile(), { mode: 'clean' })
    const Again = createPlugin(api(), { binding, guarded })
    const reloaded = new Again()
    reloaded.saved = plugin.saved
    reloaded.app = plugin.app
    await reloaded.onload()
    assert.equal(reloaded.getFontFamily(), 'FiraCode Nerd Font Mono')
  }
})

test('detected fonts become a dropdown with an automatic Nerd Font default applied to open terminals', async (t) => {
  const binding = fixture(t)
  const obsidian = api()
  const { promise: detected, resolve: release } =
    Promise.withResolvers<{ family: string; nerd: boolean }[]>()
  const Plugin = createPlugin(obsidian, { binding, listFonts: () => detected })
  const plugin = new Plugin()
  plugin.app = { vault: { adapter: { getBasePath: () => binding.vault } } }
  await plugin.onload()
  const applied: string[] = []
  plugin.terminals.add({ screen: { setFont: (f: string) => applied.push(f) } })
  release([
    { family: 'FiraCode Nerd Font Mono', nerd: true },
    { family: 'Menlo', nerd: false },
  ])
  await plugin.fontsReady
  assert.deepEqual(applied, ['FiraCode Nerd Font Mono'])
  assert.equal(plugin.getFontFamily(), 'FiraCode Nerd Font Mono')
  plugin.tabs[0].display()
  const row = obsidian.rows.find((r) => r.name === 'Font family')
  assert.ok(row)
  assert.deepEqual(row.control.options, {
    '': 'Automatic (FiraCode Nerd Font Mono)',
    'FiraCode Nerd Font Mono': 'FiraCode Nerd Font Mono · Nerd Font',
    Menlo: 'Menlo',
  })
  assert.equal(row.control.value, '')
  await row.control.change('Menlo')
  assert.deepEqual(applied, ['FiraCode Nerd Font Mono', 'Menlo'])
  assert.equal(plugin.saved.fontFamily, 'Menlo')
  // A saved font that is no longer installed stays selectable and visible.
  plugin.settings.fontFamily = 'Removed Font'
  plugin.tabs[0].display()
  const again = obsidian.rows.find((r) => r.name === 'Font family')
  assert.ok(again)
  assert.equal(
    again.control.options['Removed Font'],
    'Removed Font (not found)',
  )
  assert.equal(again.control.value, 'Removed Font')
})

test('product state cannot enter the vault through direct or aliased parents', (t) => {
  const { vault } = fixture(t)
  const alias = join(stateRoot(t), 'alias')
  mkdirSync(join(alias, '..'), { recursive: true })
  symlinkSync(vault, alias)
  for (const parent of [vault, alias]) {
    assert.throws(
      () =>
        createProductBinding(owner(vault), {
          stateRoot: join(parent, 'new-state', 'potty'),
        }),
      /vault/,
    )
    assert.equal(existsSync(join(vault, 'new-state')), false)
  }
})

test('appearance, scrollback and selected links stay within the supported subset', async (t) => {
  const binding = fixture(t),
    obsidian = api()
  const Plugin = createPlugin(obsidian, { binding })
  const plugin = new Plugin()
  plugin.app = { vault: { adapter: { getBasePath: () => binding.vault } } }
  plugin.saved = { fontSize: '900', scrollback: -5, cursor: 'beam' }
  await plugin.onload()
  plugin.tabs[0].display()
  assert.equal(plugin.appearance().fontSize, 16)
  assert.equal(plugin.appearance().cursor, 'beam')
  await obsidian.rows.find((r) => r.name === 'Font size')!.control.change('20')
  assert.equal(plugin.appearance().fontSize, 20)
  assert.equal(plugin.settings.scrollback, undefined)
  const { target } = require('../dist/runtime/apps/obsidian/workspace.cjs')
  assert.equal(target('https://example.org/a').url, 'https://example.org/a')
  assert.equal(target('Folder/My note.md').path, 'Folder/My note.md')
  for (const text of [
    'javascript:evil',
    'file:///etc/hosts',
    'https://user@evil.example',
    '../secret.md',
    '/outside.md',
    'obsidian://open',
    'https://bad host',
  ])
    assert.equal(target(text), undefined)
})

test('stop and restart require confirmation, and persistence is opt-in for the next manager', async (t) => {
  const binding = fixture(t),
    obsidian = api()
  Object.assign(obsidian, { Notice: class {} })
  let stopped = 0
  let modal!: Modal
  class Modal {
    buttons: { onclick(): void }[]
    contentEl: { createEl(tag: string, options: object): object }
    onOpen?: () => void
    constructor() {
      modal = this
      this.buttons = []
      this.contentEl = {
        createEl: (tag, options) => {
          const el = { tag, onclick() {}, ...options }
          if (tag === 'button') this.buttons.push(el)
          return el
        },
      }
    }
    open() {
      this.onOpen?.()
    }
    close() {}
  }
  Object.assign(obsidian, { Modal })
  const Plugin = createPlugin(obsidian, { binding })
  const plugin = new Plugin()
  plugin.app = { vault: { adapter: { getBasePath: () => binding.vault } } }
  await plugin.onload()
  assert.equal(plugin.managerOptions.persistent, false)
  plugin.tabs[0].display()
  await obsidian.rows
    .find((r) => r.name === 'Session lifetime')!
    .control.change('persistent')
  assert.equal(plugin.managerOptions.persistent, true)
  const manager = {
    list: async () => [{ id: 'fake' }],
    stop: async () => {
      stopped++
    },
  }
  plugin.manager = manager
  for (const id of ['restart-sidecar', 'stop-sidecar']) {
    await plugin.commands.find((c: { id: string }) => c.id === id).callback()
    assert.equal(stopped, 0)
    modal.buttons[0]!.onclick()
    assert.equal(stopped, 0)
  }
  await plugin.commands
    .find((c: { id: string }) => c.id === 'stop-sidecar')
    .callback()
  await modal.buttons[1]!.onclick()
  assert.equal(stopped, 1)
  assert.equal(plugin.manager, null)
})
