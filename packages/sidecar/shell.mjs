import os from 'node:os'
import { accessSync, constants, statSync } from 'node:fs'
import { isAbsolute, basename, join } from 'node:path'

// Selection does not execute a shell or read its startup files.
export function resolveShell(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new Error('Invalid shell configuration')
  if (Object.keys(options).some((key) => !['mode', 'executable'].includes(key)))
    throw new Error('Unknown shell option')
  const { mode = 'user' } = options
  if (!['user', 'clean'].includes(mode)) throw new Error('Invalid shell mode')
  let executable = options.executable,
    source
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

export function createShellLaunch(profile, { directory, environment }) {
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
        : environment),
      SHELL: shell.executable,
      TERM: 'vt100',
    },
  }
}
