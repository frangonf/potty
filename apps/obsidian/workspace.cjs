// Commands use Obsidian leaves for tab placement. Session ownership stays in the broker.
function target(text) {
  text = text.trim()
  if (
    !text ||
    text.length > 2048 ||
    /[\x00-\x1f\x7f\\\u202a-\u202e\u2066-\u2069]/.test(text)
  )
    return
  if (/^https?:\/\/[^\s]+$/i.test(text)) {
    try {
      const url = new URL(text)
      if (!url.username && !url.password && url.hostname)
        return { url: url.href }
    } catch {}
  }
  if (
    !text.includes(':') &&
    text.endsWith('.md') &&
    text.split('/').every((part) => part && part !== '.' && part !== '..')
  )
    return { path: text }
}
function install(plugin, api, View) {
  const { Notice, Modal, SuggestModal, TFolder } = api
  const { app } = plugin
  plugin.requests = new WeakMap()
  function handle(fn) {
    return async (...args) => {
      try {
        await fn(...args)
      } catch (e) {
        new Notice('Potty · ' + e.message)
      }
    }
  }
  const command = (id, name, callback) =>
    plugin.addCommand({ id, name, callback: handle(callback) })
  async function open(request, where = 'tab') {
    if (plugin.unloading) return
    const leaf = app.workspace.getLeaf(where)
    plugin.requests.set(leaf, request)
    await leaf.setViewState({ type: plugin.viewType, active: true })
    await app.workspace.revealLeaf(leaf)
    leaf.view.screen?.focus()
  }
  plugin.getManager = (existingOnly = false) => {
    if (plugin.manager?.ended) plugin.manager = null
    return (plugin.manager ||=
      require('./terminal-host.cjs').createSessionManager(
        plugin.binding,
        app.vault.adapter.getBasePath(),
        { ...plugin.managerOptions, existingOnly },
      ))
  }
  function current() {
    const view = app.workspace.getActiveViewOfType(View)
    if (!view?.session || view.exited)
      throw new Error('Focus a running terminal first.')
    return view
  }
  function dialog(title, detail, label, action, value) {
    const modal = new Modal(app)
    modal.onOpen = () => {
      const el = modal.contentEl
      el.createEl('h3', { text: title })
      el.createEl('p', { text: detail })
      let field
      if (value !== undefined) {
        field = el.createEl('input', { type: 'text' })
        field.value = value
        field.maxLength = 64
        field.focus()
      }
      el.createEl('button', { text: 'Cancel' }).onclick = () => modal.close()
      el.createEl('button', { text: label, cls: 'mod-cta' }).onclick = handle(
        async () => {
          modal.close()
          if (!plugin.unloading) await action(field?.value.trim())
        },
      )
    }
    modal.open()
  }
  plugin.confirmAction = dialog
  for (const restart of [false, true]) {
    const label = restart ? 'Restart' : 'Stop'
    command(
      restart ? 'restart-sidecar' : 'stop-sidecar',
      label + ' sidecar',
      async () => {
        const manager = plugin.getManager(true)
        if (!manager && !restart) return new Notice('No running sidecar.')
        const sessions = manager ? await manager.list() : []
        dialog(
          label + ' sidecar?',
          sessions.length +
            ' sessions are running. This ends every shell, including detached sessions and any work started before confirmation. Unsaved work may be lost.',
          label,
          async () => {
            if (plugin.manager !== manager)
              throw new Error('The active sidecar changed.')
            await manager?.stop()
            plugin.manager = null
            if (restart) {
              await plugin.getManager().list()
              new Notice(
                'Sidecar restarted. Open a new terminal tab to start a shell.',
              )
            } else new Notice('Sidecar stopped.')
          },
        )
      },
    )
  }
  command('new-terminal', 'New terminal tab', () => open({ fresh: true }))
  command('split-terminal', 'New terminal split', () =>
    open({ fresh: true }, 'split'),
  )
  command('switch-session', 'Switch terminal session', async () => {
    const sessions = (await plugin.getManager().list()).filter((s) => s.pid)
    if (!sessions.length) return new Notice('No running terminals.')
    new (class extends SuggestModal {
      getSuggestions(q) {
        return sessions.filter((s) =>
          s.name.toLowerCase().includes(q.toLowerCase()),
        )
      }
      renderSuggestion(s, el) {
        el.setText(
          s.name +
            ' · ' +
            s.pid +
            (s.attached ? ' · open or watch' : ' · detached'),
        )
      }
      onChooseSuggestion(s) {
        void handle(async () => {
          const view = [...plugin.terminals].find((v) => v.session?.id === s.id)
          if (!view) return open({ id: s.id, observe: s.attached })
          if (view.readOnly && !s.attached) await view.takeControl()
          await app.workspace.revealLeaf(view.leaf)
          view.screen.focus()
        })()
      }
    })(app).open()
  })
  command('rename-session', 'Rename terminal session', () => {
    const view = current()
    if (view.readOnly) throw Error('This session is read-only.')
    dialog(
      'Rename terminal',
      'Use up to 64 characters.',
      'Rename',
      (name) => {
        if (!name || /[\x00-\x1f\x7f]/.test(name))
          throw new Error('Enter a session name.')
        if (!view.session.send({ type: 'rename', name }))
          throw new Error('Session unavailable.')
        view.sessionName = name
        view.leaf.updateHeader?.()
      },
      view.sessionName,
    )
  })
  command('end-session', 'End terminal session', () => {
    const view = current()
    if (view.readOnly) throw Error('This session is read-only.')
    dialog(
      'End ' + view.sessionName + '?',
      'This ends the shell and may discard unsaved work.',
      'End session',
      () => view.session.send({ type: 'kill' }),
    )
  })
  command('copy-selection', 'Copy terminal selection', () =>
    current().screen.copy(),
  )
  command('find-text', 'Find on terminal screen', () => current().screen.find())
  command('open-selection', 'Open selected URL or vault note', () => {
    const selection = target(current().screen.selection())
    if (selection?.url)
      return dialog('Open in browser?', selection.url, 'Open', () =>
        globalThis.window.open(selection.url, '_blank', 'noopener,noreferrer'),
      )
    const note = selection?.path && app.vault.getFileByPath(selection.path)
    if (!note)
      throw new Error(
        'Select a complete HTTP(S) URL or a vault-relative Markdown file path.',
      )
    return app.workspace.getLeaf('tab').openFile(note)
  })
  if (app.workspace?.on && TFolder)
    plugin.registerEvent(
      app.workspace.on('file-menu', (menu, file) => {
        if (file instanceof TFolder)
          menu.addItem((item) =>
            item
              .setTitle('Open terminal here')
              .setIcon('terminal')
              .onClick(
                handle(() =>
                  open({
                    fresh: true,
                    folder: file.isRoot() ? undefined : file.path,
                  }),
                ),
              ),
          )
      }),
    )
}
module.exports = { target, install }
