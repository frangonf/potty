import os from 'node:os'
import { accessSync, constants, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'

// Select an executable only. Startup arguments and environment are separate policy.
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
