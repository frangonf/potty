const { lstatSync, realpathSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

function validateVault(binding, actualVault) {
  if (
    actualVault !== binding.vault ||
    realpathSync(actualVault) !== binding.vault
  )
    throw new Error('Wrong development vault')
  const marker = join(actualVault, '.potty-fixture.json')
  if (!lstatSync(marker).isFile())
    throw new Error('Invalid fixture identity file')
  const identity = JSON.parse(readFileSync(marker, 'utf8'))
  if (identity.schemaVersion !== 1 || identity.runId !== binding.runId)
    throw new Error('Wrong fixture identity')
  return actualVault
}
module.exports = { validateVault }

const { execFile } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const { randomUUID } = require('node:crypto')

async function runDiagnostic(binding, actualVault, signal) {
  validateVault(binding, actualVault)
  if (
    binding.plugin !== join(binding.vault, '.obsidian/plugins/potty-diagnostic')
  )
    throw new Error('Wrong plugin path')
  if (binding.vault !== join(binding.directory, 'vault'))
    throw new Error('Wrong run directory')
  const executable = join(binding.plugin, 'bundle/runtime/node')
  const probePath = join(binding.plugin, 'bundle/probes/runtime.mjs')
  for (const path of [
    binding.directory,
    binding.plugin,
    executable,
    probePath,
    ...['home', 'tmp', 'config', 'cache', 'state', 'data', 'reports'].map(
      (name) => join(binding.directory, name),
    ),
  ]) {
    if (realpathSync(path) !== path)
      throw new Error('Diagnostic path contains a symlink')
  }
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: join(binding.directory, 'home'),
    TMPDIR: join(binding.directory, 'tmp'),
    XDG_CONFIG_HOME: join(binding.directory, 'config'),
    XDG_CACHE_HOME: join(binding.directory, 'cache'),
    XDG_STATE_HOME: join(binding.directory, 'state'),
    XDG_DATA_HOME: join(binding.directory, 'data'),
    LANG: 'en_US.UTF-8',
    TERM: 'xterm-256color',
  }
  const startedAt = new Date().toISOString()
  const result = await new Promise((resolve) => {
    execFile(
      executable,
      [probePath],
      {
        cwd: actualVault,
        env,
        signal,
        timeout: 15000,
        maxBuffer: 1024 * 1024,
        encoding: 'utf8',
        killSignal: 'SIGKILL',
      },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }),
    )
  })
  let probe = null
  try {
    probe = JSON.parse(result.stdout)
  } catch {
    /* Recorded as a failed diagnostic. */
  }
  const passed =
    !result.error &&
    probe?.ok === true &&
    probe.pty?.exitCode === 0 &&
    probe.pty?.bytes > 0 &&
    typeof probe.snapshot?.visibleLines?.[0]?.text === 'string' &&
    probe.snapshot.visibleLines[0].text.trimEnd() === 'Potty café 界' &&
    Array.isArray(probe.snapshot?.cells) &&
    probe.snapshot.cells.some(
      (cell) => cell?.row === 0 && cell.col === 0 && cell.bold === true,
    )
  // Recheck before writing: the vault may have been removed or replaced while running.
  validateVault(binding, actualVault)
  const reports = join(binding.directory, 'reports')
  if (realpathSync(reports) !== reports)
    throw new Error('Report directory contains a symlink')
  const reportPath = join(reports, `obsidian-${randomUUID()}.json`)
  const report = {
    schemaVersion: 1,
    status: passed ? 'passed' : 'failed',
    runId: binding.runId,
    vault: actualVault,
    startedAt,
    host: {
      electron: process.versions.electron ?? null,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
    },
    error:
      result.error?.message ??
      (passed ? null : 'Probe returned invalid or unsuccessful evidence'),
    stderr: result.stderr,
    stdout: probe ? undefined : result.stdout,
    probe,
  }
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
  return { ...report, reportPath }
}
module.exports.runDiagnostic = runDiagnostic
