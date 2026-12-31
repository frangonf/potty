import { lstatSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import type { Screen } from '@potty/client-core'
import type { Snapshot } from '@potty/protocol'
import type {
  PaneLayout,
  PaneWorkspace,
} from '../../../packages/sidecar/src/pane-workspace.ts'
import type { Api, PottyPlugin } from './types.ts'

function outside(path: string, vault: string) {
  if (typeof path !== 'string' || !isAbsolute(path))
    throw Error('Use absolute paths for the project and executables.')
  const requested = resolve(path)
  check(requested)
  const actual = realpathSync(path)
  if (requested !== actual) check(actual)
  return actual

  function check(candidate: string) {
    if (
      candidate === vault ||
      candidate === sep ||
      candidate.startsWith(vault + sep) ||
      vault.startsWith(candidate + sep)
    )
      throw Error('Choose a project and programs outside this vault.')
    // Only test for the conventional marker. Never enumerate or open notes.
    let directory = lstatSync(candidate).isDirectory()
      ? candidate
      : dirname(candidate)
    while (directory !== sep) {
      if (lstatSync(join(directory, '.obsidian'), { throwIfNoEntry: false }))
        throw Error('Choose a project and programs outside Obsidian vaults.')
      directory = dirname(directory)
    }
  }
}

type Panel = { box: HTMLElement; view: Screen; last?: Snapshot }

// One disposable workspace in a dialog. Never select an existing terminal
// leaf, open the vault manager or persist a socket grant in plugin settings.
export default function showPanes(owner: PottyPlugin, { Modal, Notice }: Api) {
  if (owner.unloading || owner.managerOptions.guarded || owner.paneModal) return
  const modal = new Modal(owner.app)
  owner.paneModal = modal
  const el = modal.contentEl
  const abort = new AbortController()
  const panels = new Map<string, Panel>()
  let session: PaneWorkspace | undefined
  let latest: PaneLayout | undefined
  let focus = ''
  const active = () => owner.paneModal === modal && !owner.unloading
  modal.onClose = () => {
    if (owner.paneModal === modal) owner.paneModal = undefined
    abort.abort()
    for (const panel of panels.values()) panel.view.dispose()
    panels.clear()
  }
  modal.onOpen = () => {
    el.createEl('h2', { text: 'Local terminal-browser panes' })
    el.createEl('p', {
      text: 'Open a fresh pair of host terminals outside this vault. A private scripting socket lets local programs under your account list and focus these panes and open the chosen browser. Both terminals end when you close this dialog.',
    })
    function field(name: string, placeholder: string) {
      el.createEl('div', { text: name })
      const input = el.createEl('input', { type: 'text' })
      input.setAttribute('aria-label', name)
      input.autocomplete = 'off'
      input.spellcheck = false
      input.placeholder = placeholder
      input.style.cssText = 'width:100%;margin:4px 0 12px'
      return input
    }
    function check(name: string, detail: string) {
      const label = el.createEl('label')
      label.style.cssText =
        'display:flex;align-items:center;gap:8px;margin:12px 0'
      const input = el.ownerDocument.createElement('input')
      input.type = 'checkbox'
      input.setAttribute('aria-label', name)
      const span = el.ownerDocument.createElement('span')
      span.textContent = detail
      label.append(input, span)
      return input
    }
    const project = field('Project folder', '/path/to/project')
    const browser = field(
      'Terminal-browser executable',
      '/opt/browser/bin/terminal-browser',
    )
    const agent = field(
      'Agent arguments',
      'Optional JSON array, e.g. ["/opt/agent/bin/agent"]',
    )
    el.createEl('p', {
      text: 'Leave agent arguments empty for clean Bash. Programs run as you, with a temporary home. Keep secrets out of arguments.',
    })
    const grant = check(
      'Allow agent input',
      'Allow socket clients to paste into my agent and send Ctrl+V. Never grant this to a shell.',
    )
    const trust = check(
      'Trust local programs',
      'I trust the project, executables and processes running under my account.',
    )
    const status = el.createEl('div')
    status.setAttribute('role', 'status')
    const cancel = el.createEl('button', { text: 'Cancel' })
    cancel.onclick = () => modal.close()
    const start = el.createEl('button', {
      text: 'Start private panes',
      cls: 'mod-cta',
    })
    start.style.marginLeft = '8px'
    start.onclick = async (event) => {
      if (!event.isTrusted || !active() || start.disabled || session) return
      if (!trust.checked) {
        status.textContent =
          'Review and confirm the local scripting grant first.'
        return
      }
      start.disabled = true
      status.textContent = 'Starting local terminals…'
      try {
        const { vault, plugin } = owner.binding
        const validateDirectory = (path: string) => {
          if (owner.app.vault.adapter.getBasePath() !== vault)
            throw Error('Vault changed.')
          return outside(path, vault)
        }
        const root = validateDirectory(project.value)
        const executable = browser.value
        outside(executable, vault)
        const args: unknown = agent.value.trim()
          ? JSON.parse(agent.value)
          : undefined
        if (args !== undefined) {
          if (
            !Array.isArray(args) ||
            !args.length ||
            args.some((v) => typeof v !== 'string')
          )
            throw Error(
              'Use a JSON array with a program and literal arguments.',
            )
          outside(args[0], vault)
        }
        const {
          openPanes,
        }: typeof import('../../../packages/sidecar/src/pane-workspace.ts') = require(
          join(plugin, 'bundle/sidecar/pane-workspace.mjs'),
        )
        const {
          mountTerminal,
        }: typeof import('../../../packages/client-core/src/terminal.ts').default = require(
          join(plugin, 'terminal-client.cjs'),
        )
        const allowInput = grant.checked
        session = await openPanes(
          {
            root,
            browser: executable,
            agent: args,
            allowInput,
            executable: join(plugin, 'bundle/runtime/node'),
            signal: abort.signal,
            validateDirectory,
          },
          (layout) => {
            latest = layout
            if (session && active()) draw(layout)
          },
        )
        if (!active()) return await session.close()
        void session.closed.then(
          () => {
            if (active()) modal.close()
          },
          () => new Notice('Potty could not clean up the private panes.'),
        )
        el.empty()
        if (modal.modalEl)
          modal.modalEl.style.cssText += ';width:94vw;max-width:94vw'
        const caption = el.createEl('div')
        caption.style.marginBottom = '12px'
        const area = el.createEl('div')
        area.style.cssText = 'display:flex;gap:8px;height:68vh'
        function draw(layout: PaneLayout) {
          caption.textContent =
            layout.notice ||
            'Private local pair · ' +
              (allowInput ? 'Agent paste enabled' : 'Agent paste disabled') +
              ' · Close to end both terminals'
          area.style.flexDirection = (
            {
              right: 'row',
              left: 'row-reverse',
              up: 'column-reverse',
              down: 'column',
            } as const
          )[layout.direction]
          for (const [id, panel] of panels)
            if (!layout.panes.some((p) => p.id === id)) {
              panel.view.dispose()
              panel.box.remove()
              panels.delete(id)
            }
          for (const [index, pane] of layout.panes.entries()) {
            const { id } = pane
            let panel = panels.get(id)
            if (!panel) {
              const box = el.ownerDocument.createElement('div')
              box.style.cssText =
                'min-width:0;min-height:0;border-radius:8px;overflow:hidden'
              area.append(box)
              const view = mountTerminal(
                box,
                (message) => {
                  if (!active() || !session) return false
                  if (message.type === 'focus' && message.focused)
                    session.focus(id)
                  return session.send(id, message)
                },
                {
                  fontFamily: owner.getFontFamily?.(),
                  ...owner.appearance?.(),
                },
              )
              panel = { box, view }
              panels.set(id, panel)
            }
            panel.box.style.flex = String(
              layout.panes.length === 1
                ? 1
                : index
                  ? layout.size
                  : 1 - layout.size,
            )
            panel.box.style.outline =
              layout.focused === id
                ? '2px solid var(--interactive-accent)'
                : 'none'
            panel.view.status(
              pane.name + (id === layout.focused ? ' · active' : ''),
            )
            if (pane.snapshot && panel.last !== pane.snapshot) {
              panel.view.render(pane.snapshot)
              panel.last = pane.snapshot
            }
          }
          if (focus !== layout.focused) {
            focus = layout.focused
            for (const panel of panels.values()) panel.view.resize()
            panels.get(focus)?.view.focus()
          }
        }
        if (latest) draw(latest)
      } catch (error) {
        if (!active()) return
        if (session) {
          modal.close()
          new Notice('Potty could not open the pane display.')
          return
        }
        status.textContent =
          error instanceof SyntaxError
            ? 'Use a JSON array for agent arguments.'
            : error.message
        start.disabled = false
      }
    }
  }
  modal.open()
}
