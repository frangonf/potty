import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  lstatSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { prepareObsidian } from './obsidian/prepare.mjs'
const require = createRequire(import.meta.url)
const createPlugin = require('../apps/obsidian/plugin.cjs')

function api() {
  const rows = []
  class Control {
    constructor() {
      this.options = {}
    }
    addOption(key, label) {
      this.options[key] = label
      return this
    }
    setValue(value) {
      this.value = value
      return this
    }
    setPlaceholder() {
      return this
    }
    setDisabled(value) {
      this.disabled = value
      return this
    }
    onChange(callback) {
      this.change = callback
      return this
    }
  }
  return {
    rows,
    Plugin: class {
      constructor() {
        this.commands = []
        this.tabs = []
      }
      async loadData() {
        return this.saved ?? null
      }
      async saveData(value) {
        this.saved = structuredClone(value)
      }
      addSettingTab(tab) {
        this.tabs.push(tab)
      }
      registerView() {}
      addCommand(command) {
        this.commands.push(command)
      }
    },
    ItemView: class {},
    Notice: class {
      constructor(message) {
        throw new Error(message)
      }
    },
    PluginSettingTab: class {
      constructor() {
        this.containerEl = {
          empty() {
            rows.length = 0
          },
        }
      }
    },
    Setting: class {
      constructor() {
        rows.push(this)
      }
      setName(value) {
        this.name = value
        return this
      }
      setDesc(value) {
        this.description = value
        return this
      }
      setDisabled(value) {
        this.disabled = value
        return this
      }
      addDropdown(callback) {
        this.control = new Control()
        callback(this.control)
        return this
      }
      addText(callback) {
        this.control = new Control()
        callback(this.control)
        return this
      }
    },
  }
}
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'potty-settings-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bundle = join(root, 'bundle')
  mkdirSync(join(bundle, 'runtime'), { recursive: true })
  mkdirSync(join(bundle, 'probes'))
  writeFileSync(join(bundle, 'runtime/node'), 'must not execute on load')
  writeFileSync(join(bundle, 'probes/native.mjs'), '')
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
  assert.equal(obsidian.rows[0].control.disabled, true)
  assert.equal(obsidian.rows[1].control.disabled, true)
  await obsidian.rows[0].control.change('user')
  await obsidian.rows[1].control.change('/bin/zsh')
  assert.deepEqual(plugin.getShellProfile(), { mode: 'clean' })
  assert.equal(plugin.manager, undefined)
})

test('the normal plugin binds its actual vault and private state without requiring a diagnostic marker', async (t) => {
  const f = fixture(t)
  rmSync(join(f.vault, '.potty-fixture.json'))
  const obsidian = api()
  const Plugin = createPlugin(obsidian)
  const plugin = new Plugin()
  plugin.manifest = { dir: '.obsidian/plugins/potty-diagnostic' }
  plugin.app = { vault: { adapter: { getBasePath: () => f.vault } } }
  await plugin.onload()
  assert.equal(plugin.binding.vault, f.vault)
  assert.equal(plugin.binding.plugin, f.plugin)
  assert.equal(plugin.binding.directory, join(f.plugin, '.potty-state'))
  assert.deepEqual(plugin.getShellProfile(), { mode: 'user' })
  for (const name of ['', 'home', 'tmp', 'config', 'cache', 'state', 'data']) {
    const stat = lstatSync(join(plugin.binding.directory, name))
    assert.equal(stat.isDirectory(), true)
    assert.equal(stat.mode & 0o777, 0o700)
    assert.equal(stat.uid, process.getuid())
  }
  assert.equal(plugin.manager, undefined)
  assert.deepEqual(
    plugin.commands.map((c) => c.id),
    ['open-terminal'],
  )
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
  assert.deepEqual(obsidian.rows[0].control.options, {
    user: 'User shell',
    clean: 'Clean environment',
  })
  assert.equal(obsidian.rows[0].control.value, 'user')
  await obsidian.rows[1].control.change('/custom shell/zsh')
  assert.deepEqual(plugin.getShellProfile(), {
    mode: 'user',
    executable: '/custom shell/zsh',
  })
  await obsidian.rows[0].control.change('clean')
  assert.deepEqual(plugin.getShellProfile(), { mode: 'clean' })
  assert.equal(obsidian.rows[1].control.disabled, true)
  assert.deepEqual(plugin.saved, {
    shellMode: 'clean',
    shellExecutable: '/custom shell/zsh',
  })
  const reloaded = new Plugin()
  reloaded.app = plugin.app
  reloaded.saved = plugin.saved
  await reloaded.onload()
  assert.deepEqual(reloaded.getShellProfile(), { mode: 'clean' })
  reloaded.tabs[0].display()
  await obsidian.rows[0].control.change('user')
  assert.deepEqual(reloaded.getShellProfile(), {
    mode: 'user',
    executable: '/custom shell/zsh',
  })
  assert.equal(reloaded.manager, undefined)
})
