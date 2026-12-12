// Shell settings choose a new session's profile and never replace a running shell.
// The font is display-only, so it applies to open terminals immediately.
module.exports = async function installShellSettings(
  plugin,
  api,
  { guarded, validateProfile, listFonts },
) {
  const { PluginSettingTab, Setting } = api
  const fonts = require('./fonts.cjs')
  const data = await plugin.loadData()
  const fontFamily = typeof data?.fontFamily === 'string' ? data.fontFamily : ''
  plugin.settings = guarded
    ? { shellMode: 'clean', shellExecutable: '', fontFamily }
    : {
        shellMode: data?.shellMode ?? 'user',
        shellExecutable: data?.shellExecutable ?? '',
        fontFamily,
      }
  const choices = [
    ['fontSize', 'Font size', ['16', '12', '14', '18', '20', '24']],
    ['cursor', 'Cursor shape', ['outline', 'beam', 'underline']],
    ['palette', 'Colors', ['midnight', 'paper', 'obsidian']],
    [
      'scrollback',
      'Scrollback rows for new sessions',
      ['5000', '0', '1000', '10000', '20000'],
    ],
  ]
  if (!guarded)
    choices.push(['lifetime', 'Session lifetime', ['foreground', 'persistent']])
  for (const [key, , values] of choices)
    if (values.includes(data?.[key])) plugin.settings[key] = data[key]
  plugin.managerOptions.persistent = plugin.settings.lifetime === 'persistent'
  plugin.appearance = () => ({
    fontSize: Number(plugin.settings.fontSize || 16),
    cursor: plugin.settings.cursor,
    palette: plugin.settings.palette,
  })
  // Empty means automatic: the first installed Nerd Font Mono, else Obsidian's
  // monospace font (Settings → Appearance → Font).
  plugin.getFontFamily = () => {
    const chosen = plugin.settings.fontFamily.trim()
    if (chosen) return chosen
    const automatic = fonts.automaticFont(plugin.fonts)
    if (automatic) return automatic
    try {
      const body = globalThis.document?.body
      return body
        ? getComputedStyle(body).getPropertyValue('--font-monospace').trim()
        : ''
    } catch {
      return ''
    }
  }
  const applyFont = () => {
    for (const view of plugin.terminals || [])
      view.screen?.setFont(plugin.getFontFamily())
  }
  // undefined while loading, null when the system cannot list fonts.
  plugin.fonts = undefined
  plugin.fontsReady = Promise.resolve()
    .then(() =>
      (listFonts || (() => fonts.listMonospaceFonts(globalThis.window)))(),
    )
    .catch(() => null)
    .then((list) => {
      plugin.fonts = list ?? null
      if (!plugin.settings.fontFamily.trim()) applyFont()
    })
  plugin.getShellProfile = () => {
    if (guarded) return { mode: 'clean' }
    const { shellMode: mode, shellExecutable } = plugin.settings
    if (typeof shellExecutable !== 'string')
      throw new Error('Invalid shell executable setting')
    const profile = {
      mode,
      ...(mode === 'user' && shellExecutable !== ''
        ? { executable: shellExecutable }
        : {}),
    }
    validateProfile(profile)
    return profile
  }
  plugin.addSettingTab(
    new (class extends PluginSettingTab {
      display() {
        this.containerEl.empty()
        new Setting(this.containerEl)
          .setName('Shell environment')
          .setDesc(
            guarded
              ? 'This diagnostic is locked to clean mode. Neither mode is a filesystem sandbox.'
              : 'New sessions only. User shell loads your normal startup files and can save history. Neither mode is a filesystem sandbox. Exit and reopen a shell to apply changes.',
          )
          .addDropdown((control) =>
            control
              .addOption('user', 'User shell')
              .addOption('clean', 'Clean environment')
              .setValue(plugin.settings.shellMode)
              .setDisabled(guarded)
              .onChange(async (value) => {
                if (guarded) return
                plugin.settings.shellMode = value
                await plugin.saveData({ ...plugin.settings })
                this.display()
              }),
          )
        new Setting(this.containerEl)
          .setName('Shell executable override')
          .setDesc(
            'User mode only. Leave blank for your OS account shell. Use an absolute executable path, not a command with arguments.',
          )
          .addText((control) =>
            control
              .setPlaceholder('/bin/zsh')
              .setValue(plugin.settings.shellExecutable)
              .setDisabled(guarded || plugin.settings.shellMode !== 'user')
              .onChange(async (value) => {
                if (guarded) return
                plugin.settings.shellExecutable = value
                await plugin.saveData({ ...plugin.settings })
              }),
          )
        const font = new Setting(this.containerEl)
          .setName('Font family')
          .setDesc(
            'Applies to open terminals immediately. Nerd Fonts show icons. "Symbols Nerd Font Mono" is always tried as a fallback.',
          )
        const save = async (value) => {
          plugin.settings.fontFamily = value
          await plugin.saveData({ ...plugin.settings })
          applyFont()
        }
        if (Array.isArray(plugin.fonts)) {
          font.addDropdown((control) => {
            const automatic = fonts.automaticFont(plugin.fonts)
            control.addOption(
              '',
              'Automatic (' + (automatic || "Obsidian's monospace font") + ')',
            )
            for (const { family, nerd } of plugin.fonts)
              control.addOption(family, family + (nerd ? ' · Nerd Font' : ''))
            const current = plugin.settings.fontFamily
            if (current && !plugin.fonts.some((f) => f.family === current))
              control.addOption(current, current + ' (not found)')
            control.setValue(current).onChange(save)
          })
        } else {
          font.addText((control) =>
            control
              .setPlaceholder('FiraCode Nerd Font Mono')
              .setValue(plugin.settings.fontFamily)
              .onChange(save),
          )
          if (plugin.fonts === undefined)
            void plugin.fontsReady.then(() => this.display())
        }
        for (const [key, label, values] of choices) {
          const row = new Setting(this.containerEl).setName(label)
          if (key === 'lifetime')
            row.setDesc(
              'Applies to the next sidecar. Foreground stops shells on unload. Persistent keeps shells and the launch environment in memory after quitting. Use Stop sidecar to end all sessions.',
            )
          row.addDropdown((control) => {
            for (const value of values) control.addOption(value, value)
            control
              .setValue(plugin.settings[key] || values[0])
              .onChange(async (value) => {
                if (!values.includes(value)) return
                plugin.settings[key] = value
                await plugin.saveData({ ...plugin.settings })
                if (key === 'lifetime') {
                  plugin.managerOptions.persistent = value === 'persistent'
                  return
                }
                if (key !== 'scrollback')
                  for (const view of plugin.terminals)
                    view.screen?.setAppearance?.(plugin.appearance())
              })
          })
        }
      }
    })(plugin.app, plugin),
  )
}
