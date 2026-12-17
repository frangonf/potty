// Explicit maintainer command. The only argument is a trusted bundle, never
// a vault or executable. Use a short temporary root for macOS Unix sockets.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { join, isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { packageObsidian } from '../apps/obsidian/package.mjs'
import { createFixture } from './fixture.mjs'
import { canvasHarness } from './canvas.mjs'

const tmux = process.env.POTTY_TMUX
if (tmux && !/^\/[a-zA-Z0-9._+/-]+\/tmux$/.test(tmux))
  throw new Error('Expected an absolute tmux path')
const bundle = process.argv[2]
if (process.argv.length !== 3 || !isAbsolute(bundle))
  throw new Error('Usage: pnpm bench:package /absolute/trusted-bundle')
const root = realpathSync(mkdtempSync('/tmp/potty-'))
try {
  const { plugin, checksums } = packageObsidian(bundle, join(root, 'build'), {
    wasm: process.env.POTTY_VT_WASM,
  })
  const { vault, directory, runId } = createFixture(root)
  const dir = '.obsidian/plugins/potty'
  const dest = join(vault, dir)
  assert.deepEqual(
    JSON.parse(readFileSync(join(vault, '.potty-fixture.json'))),
    { schemaVersion: 1, runId },
  )
  cpSync(plugin, dest, { recursive: true, verbatimSymlinks: true })
  const files = readFileSync(checksums, 'utf8').trimEnd().split('\n')
  for (const line of files) {
    const [hash, file] = line.split('  ')
    assert.equal(
      createHash('sha256')
        .update(readFileSync(join(vault, '.obsidian/plugins', file)))
        .digest('hex'),
      hash,
      file,
    )
  }
  assert.equal(
    existsSync(join(dest, 'bundle/node_modules/@gkoreli/ghostty-vt-js')),
    true,
  )
  process.env.XDG_STATE_HOME = join(directory, 'state')
  await exercise(vault, dir, directory)
  console.log(
    JSON.stringify({
      status: 'passed',
      platform: process.platform,
      arch: process.arch,
      files: files.length,
      host: 'simulated',
      mode: 'clean',
      initial: [72, 18],
      resized: [91, 23],
      reattached: true,
      independentTabs: true,
      tmux: !!tmux,
      cleanup: true,
    }),
  )
} finally {
  rmSync(root, { recursive: true, force: true })
}

async function exercise(vault, dir, directory) {
  const require = createRequire(import.meta.url)
  const app = { vault: { adapter: { getBasePath: () => vault } } }
  const commands = new Map()
  const api = {
    Plugin: class {
      constructor(app, manifest) {
        this.app = app
        this.manifest = manifest
      }
      async loadData() {
        return { shellMode: 'clean' }
      }
      registerView(type, create) {
        this.create = create
      }
      addSettingTab() {}
      addCommand(command) {
        commands.set(command.id, command)
        this.command = command
      }
    },
    Notice: class {
      constructor(message) {
        throw new Error(message)
      }
    },
    PluginSettingTab: class {},
    ItemView: class {
      constructor() {
        this.app = app
        this.h = canvasHarness()
        this.contentEl = this.h.doc.createElement('container')
      }
    },
  }
  const module = { exports: {} }
  new Function(
    'module',
    'exports',
    'require',
    readFileSync(join(vault, dir, 'main.js'), 'utf8'),
  )(module, module.exports, (id) => (id === 'obsidian' ? api : require(id)))
  const manifest = JSON.parse(readFileSync(join(vault, dir, 'manifest.json')))
  const plugin = new module.exports(app, { ...manifest, dir })
  await plugin.onload()
  assert.deepEqual(plugin.getShellProfile(), { mode: 'clean' })
  assert.ok(
    plugin.binding.directory.startsWith(
      join(directory, 'state', 'potty') + '/',
    ),
  )
  plugin.managerOptions.environment = {
    HOME: join(directory, 'home'),
    PATH: '/usr/bin:/bin',
  }
  let view, area
  app.workspace = {
    getLeavesOfType: () => [],
    getLeaf: () => ({
      async setViewState() {
        view = this.view = plugin.create(this)
        view.leaf = this
        const opening = view.onOpen()
        area = view.contentEl.children[0].children[1]
        size(72, 18)
        await opening
      },
    }),
    revealLeaf() {},
  }
  function size(cols, rows) {
    area.clientWidth = cols * 10
    area.clientHeight = rows * 23
    view.h.observers[0]()
  }
  function enter(text) {
    const input = area.children.find((n) => n.tag === 'textarea')
    input.value = text
    input.listeners.input({ isComposing: false })
    input.listeners.keydown({
      key: 'Enter',
      preventDefault() {},
      stopPropagation() {},
    })
  }
  async function waitFor(label, predicate) {
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      if (view.latestSnapshot && predicate(view.latestSnapshot)) return
      await delay(20)
    }
    throw new Error('Timed out waiting for ' + label)
  }
  const hasLine = (text) => (frame) =>
    frame.visibleLines.some((l) => l.text.trim() === text)
  let shell
  try {
    assert.equal(plugin.command.id, 'open-terminal')
    await plugin.command.callback()
    shell = view.shellPid
    assert.ok(shell > 0)
    await waitFor('initial grid', (f) => f.cols === 72 && f.rows === 18)
    enter(
      "export POTTY_SMOKE=preserved; printf '\\n\\033[1;32mcafé 界\\033[0m\\n'; stty size",
    )
    await waitFor(
      'Unicode and initial PTY size',
      (f) =>
        hasLine('18 72')(f) &&
        hasLine('café 界')(f) &&
        f.cells.some((c) => c.text === '界' && c.width === 2 && c.bold),
    )
    assert.ok(
      view.h.calls.some(
        (c) => c.op === 'text' && c.text === '界' && c.font.startsWith('bold '),
      ),
    )
    size(91, 23)
    await waitFor('resize', (f) => f.cols === 91 && f.rows === 23)
    enter('stty size')
    await waitFor('resized PTY', hasLine('23 91'))
    if (tmux) {
      // A single foreground session with a private socket, no config, and a
      // deadline inside the pane so failed assertions cannot leave it alive.
      enter(
        tmux +
          ' -S "$TMPDIR/smoke.sock" -f /dev/null new-session /bin/bash --noprofile --norc -c ' +
          '\'printf "\\\\nTMUX_READY\\\\n"; read -t 10 value; printf "\\\\nGOT:%s\\\\n" "$value"; sleep 1\'' +
          '; printf "\\nTMUX_DONE\\n"',
      )
      await waitFor(
        'tmux screen',
        (f) => f.isAltScreen && hasLine('TMUX_READY')(f),
      )
      enter('potty')
      await waitFor('tmux input', hasLine('GOT:potty'))
      await waitFor(
        'tmux exit',
        (f) => !f.isAltScreen && hasLine('TMUX_DONE')(f),
      )
      enter('stty size')
      await waitFor('restored grid', hasLine('23 91'))
    }
    await view.onClose()
    await plugin.command.callback()
    assert.equal(view.shellPid, shell)
    await waitFor('prior screen', hasLine('23 91'))
    enter('printf \'\\nRESTORED:%s\\n\' "$POTTY_SMOKE"')
    await waitFor('shell state', hasLine('RESTORED:preserved'))
    const original = view
    await commands.get('new-terminal').callback()
    assert.ok(view.shellPid > 0)
    assert.notEqual(view.shellPid, shell)
    assert.equal((await plugin.manager.list()).length, 2)
    enter('printf "\\nSECOND:%s\\n" "$POTTY_SMOKE"')
    await waitFor('isolated shell', hasLine('SECOND:'))
    const second = view.shellPid
    await view.onClose()
    assert.equal(
      (await plugin.manager.list()).filter((s) => !s.attached).length,
      1,
    )
    await plugin.command.callback()
    assert.equal(view.shellPid, second)
    enter('echo FINAL; exit 7')
    await waitFor(
      'final screen and exit',
      (frame) => view.exited && hasLine('FINAL')(frame),
    )
    assert.match(
      view.contentEl.children[0].children[0].textContent,
      /Shell exited \(7\)/,
    )
    await view.onClose()
    await original.onClose()
  } finally {
    plugin.onunload()
    await plugin.manager?.closed
  }
  for (const pid of [shell, plugin.manager.pid])
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
}
