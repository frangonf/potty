import os from 'node:os'
import { accessSync, constants, statSync } from 'node:fs'
import { isAbsolute, basename, join } from 'node:path'
/** @import { ShellProfile } from '@potty/protocol' */
/** @import { Environment, Shell } from './src/types.ts' */

// Selection does not execute a shell or read its startup files.
/**
 * @param {any} [options] An untrusted shell profile.
 * @returns {Shell}
 */
export function resolveShell(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new Error('Invalid shell configuration')
  if (Object.keys(options).some((key) => !['mode', 'executable'].includes(key)))
    throw new Error('Unknown shell option')
  const { mode = 'user' } = options
  if (!['user', 'clean'].includes(mode)) throw new Error('Invalid shell mode')
  let executable = options.executable
  let source
  if (mode === 'clean') {
    if (executable !== undefined)
      throw new Error('Executable override is not allowed in clean mode')
    executable = '/bin/bash'
    source = 'clean'
  } else {
    source = executable === undefined ? 'account' : 'override'
    if (executable === undefined) executable = os.userInfo().shell
  }
  if (
    typeof executable !== 'string' ||
    !isAbsolute(executable) ||
    executable.includes('\0')
  )
    throw new Error('Shell executable must be an absolute path')
  try {
    accessSync(executable, constants.X_OK)
    if (!statSync(executable).isFile())
      throw new Error('Shell path is not a file')
  } catch (cause) {
    throw new Error('Shell executable is unavailable or not executable', {
      cause,
    })
  }
  return { executable, mode, source }
}

// Variables that describe Obsidian's own process or another terminal, not the user's setup.
const DROPPED_PREFIXES = [
  'ELECTRON_',
  'GHOSTTY_',
  'ITERM_',
  'KITTY_',
  'VSCODE_',
  'WEZTERM_',
]
const DROPPED = new Set([
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'TERM_SESSION_ID',
  'COLORTERM',
  'LC_TERMINAL',
  'LC_TERMINAL_VERSION',
  'TMUX',
  'TMUX_PANE',
  'STY',
  'PWD',
  'OLDPWD',
  'SHLVL',
  '_',
  'COLUMNS',
  'LINES',
])
const LOCALE_KEYS = ['LC_ALL', 'LC_CTYPE', 'LANG']

/**
 * @param {Environment} environment
 * @param {NodeJS.Platform} [platform]
 */
export function userEnvironment(environment, platform = process.platform) {
  /** @type {Environment} */
  const env = {}
  for (const [key, value] of Object.entries(environment))
    if (!DROPPED.has(key) && !DROPPED_PREFIXES.some((p) => key.startsWith(p)))
      env[key] = value
  // GUI launches often have no locale; without one, shells fall back to the C locale.
  if (!LOCALE_KEYS.some((key) => env[key]))
    env.LANG = platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8'
  return env
}

/**
 * @param {ShellProfile} profile
 * @param {{ directory: string, environment?: Environment, platform?: NodeJS.Platform }} options
 */
export function createShellLaunch(
  profile,
  { directory, environment, platform },
) {
  const shell = resolveShell(profile)
  const clean = shell.mode === 'clean'
  return {
    ...shell,
    // Unknown executables receive no guessed shell flags. The PTY supplies a TTY.
    args: clean
      ? ['--noprofile', '--norc', '+H', '-i']
      : ['bash', 'zsh', 'fish', 'ksh'].includes(basename(shell.executable))
        ? ['-l', '-i']
        : [],
    env: {
      ...(clean
        ? {
            PATH: '/usr/bin:/bin',
            HOME: join(directory, 'home'),
            TMPDIR: join(directory, 'tmp'),
            XDG_CONFIG_HOME: join(directory, 'config'),
            XDG_CACHE_HOME: join(directory, 'cache'),
            XDG_STATE_HOME: join(directory, 'state'),
            XDG_DATA_HOME: join(directory, 'data'),
            LANG: 'en_US.UTF-8',
            PS1: 'potty$ ',
            HISTFILE: '/dev/null',
          }
        : userEnvironment(/** @type {Environment} */ (environment), platform)),
      SHELL: shell.executable,
      // A baseline every system has, with no padding in drawing capabilities.
      // Capabilities are advertised through the environment, not a custom terminfo entry.
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM: 'potty',
    },
  }
}
