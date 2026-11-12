// Settings choose a new session's profile. They never replace a running shell.
module.exports = async function installShellSettings(
  plugin,
  api,
  { guarded, validateProfile },
) {
  const { PluginSettingTab, Setting } = api
  const data = await plugin.loadData()
  plugin.settings = guarded
    ? { shellMode: 'clean', shellExecutable: '' }
    : {
        shellMode: data?.shellMode ?? 'user',
        shellExecutable: data?.shellExecutable ?? '',
      }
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
      }
    })(plugin.app, plugin),
  )
}
