import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  resolveShell,
  createShellLaunch,
} from '../../../dist/runtime/packages/sidecar/shell.mjs'

function executable(t, name = 'account shell') {
  const directory = mkdtempSync(join(os.tmpdir(), 'potty-shell-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, name)
  writeFileSync(path, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
  return path
}

test('defaults to the effective account shell rather than the inherited SHELL variable', (t) => {
  const path = executable(t)
  t.mock.method(os, 'userInfo', () => ({ shell: path }))
  const previous = process.env.SHELL
  process.env.SHELL = '/not-the-account-shell'
  t.after(() => {
    if (previous === undefined) delete process.env.SHELL
    else process.env.SHELL = previous
  })
  assert.deepEqual(resolveShell(), {
    executable: path,
    mode: 'user',
    source: 'account',
  })
})

test('an explicit executable override takes precedence without an account lookup', (t) => {
  const path = executable(t, 'explicit shell with spaces')
  t.mock.method(os, 'userInfo', () => {
    throw new Error('Account lookup must not run')
  })
  assert.deepEqual(resolveShell({ executable: path }), {
    executable: path,
    mode: 'user',
    source: 'override',
  })
})

test('clean test mode fixes Bash without account lookup and rejects executable overrides', (t) => {
  t.mock.method(os, 'userInfo', () => {
    throw new Error('Clean mode must not inspect the account')
  })
  assert.deepEqual(resolveShell({ mode: 'clean' }), {
    executable: '/bin/bash',
    mode: 'clean',
    source: 'clean',
  })
  assert.throws(
    () => resolveShell({ mode: 'clean', executable: '/bin/sh' }),
    /override.*clean/i,
  )
})

test('invalid shell configuration fails before an account lookup', (t) => {
  t.mock.method(os, 'userInfo', () => {
    throw new Error('Unexpected account lookup')
  })
  for (const options of [
    null,
    [],
    'clean',
    { mode: 'typo' },
    { mode: null },
    { shell: '/bin/sh' },
  ])
    assert.throws(() => resolveShell(options), /configuration|mode|option/i)
})

test('rejects invalid, missing, non-executable, and command-string overrides without fallback', (t) => {
  const path = executable(t)
  const notExecutable = join(dirname(path), 'not executable')
  writeFileSync(notExecutable, '#!/bin/sh\nexit 0\n', { mode: 0o600 })
  t.mock.method(os, 'userInfo', () => {
    throw new Error('Invalid overrides must not fall back to the account')
  })
  for (const candidate of [
    '',
    null,
    23,
    'bash',
    '/bin/bash -i',
    '/missing/potty-shell',
    '/bin/sh\0bad',
    dirname(path),
    notExecutable,
  ])
    assert.throws(
      () => resolveShell({ executable: candidate }),
      /shell|absolute|executable/i,
    )
})

test('an executable symlink keeps its configured path', (t) => {
  const target = executable(t)
  const link = join(dirname(target), 'profile shell')
  symlinkSync(target, link)
  assert.deepEqual(resolveShell({ executable: link }), {
    executable: link,
    mode: 'user',
    source: 'override',
  })
})

test('the selected account executable runs literally with spaces and keeps the current UID', (t) => {
  const path = executable(t, 'selected shell with spaces')
  writeFileSync(
    path,
    '#!/bin/sh\nprintf "SELECTED_EXECUTABLE\\n"\nexec /bin/sh "$@"\n',
    { mode: 0o700 },
  )
  t.mock.method(os, 'userInfo', () => ({ shell: path }))
  const shell = resolveShell()
  const result = spawnSync(
    shell.executable,
    ['-c', 'printf "USER:%s\\n" "$(id -u)"'],
    {
      cwd: dirname(path),
      env: {
        PATH: '/usr/bin:/bin',
        HOME: dirname(path),
        TMPDIR: dirname(path),
      },
      encoding: 'utf8',
      timeout: 5000,
    },
  )
  assert.equal(result.error, undefined)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(
    result.stdout,
    'SELECTED_EXECUTABLE\nUSER:' + process.getuid() + '\n',
  )
})

test('a user launch keeps the supplied user environment and enables Bash login startup without clean flags', (t) => {
  const directory = '/synthetic/state'
  const environment = {
    HOME: '/synthetic/user',
    PATH: '/custom/bin:/bin',
    POTTY_TOKEN: 'inherited',
    TERMINAL_BROWSER_TERMINAL_SOCKET: '/synthetic/outer.sock',
    NODE_OPTIONS: '--trace-warnings',
  }
  const before = { ...environment }
  const launch = createShellLaunch(
    { mode: 'user', executable: '/bin/bash' },
    { directory, environment },
  )
  assert.equal(launch.executable, '/bin/bash')
  assert.deepEqual(launch.args, ['-l', '-i'])
  assert.equal(launch.env.HOME, '/synthetic/user')
  assert.equal(launch.env.PATH, '/custom/bin:/bin')
  assert.equal(launch.env.POTTY_TOKEN, 'inherited')
  assert.equal(launch.env.TERMINAL_BROWSER_TERMINAL_SOCKET, undefined)
  assert.equal(launch.env.NODE_OPTIONS, '--trace-warnings')
  assert.equal(launch.env.SHELL, '/bin/bash')
  assert.equal(launch.env.TERM, 'xterm-256color')
  assert.equal(launch.env.HISTFILE, undefined)
  assert.deepEqual(environment, before)
})

test('a clean launch excludes the supplied user environment and keeps private paths and disabled history', () => {
  const launch = createShellLaunch(
    { mode: 'clean' },
    {
      directory: '/synthetic/state',
      environment: {
        HOME: '/personal',
        PATH: '/custom',
        SSH_AUTH_SOCK: '/secret',
        NODE_OPTIONS: '--bad',
        HISTFILE: '/personal/history',
      },
    },
  )
  assert.deepEqual(launch.args, ['--noprofile', '--norc', '+H', '-i'])
  assert.equal(launch.env.HOME, '/synthetic/state/home')
  assert.equal(launch.env.TMPDIR, '/synthetic/state/tmp')
  assert.equal(launch.env.XDG_CONFIG_HOME, '/synthetic/state/config')
  assert.equal(launch.env.PATH, '/usr/bin:/bin')
  assert.equal(launch.env.HISTFILE, '/dev/null')
  assert.equal(launch.env.SSH_AUTH_SOCK, undefined)
  assert.equal(launch.env.NODE_OPTIONS, undefined)
})

test('a missing or invalid account shell is an error, not a silent Bash fallback', (t) => {
  let shell = null
  t.mock.method(os, 'userInfo', () => ({ shell }))
  for (shell of [null, undefined, '', 'bash', '/missing/potty-account-shell'])
    assert.throws(() => resolveShell(), /shell|absolute|executable/i)
})

test('a user launch drops Electron, foreign-terminal, and stale shell-state variables but keeps the rest', () => {
  const launch = createShellLaunch(
    { mode: 'user', executable: '/bin/bash' },
    {
      directory: '/synthetic/state',
      platform: 'darwin',
      environment: {
        HOME: '/synthetic/user',
        PATH: '/custom/bin:/bin',
        LANG: 'fr_FR.UTF-8',
        SSH_AUTH_SOCK: '/synthetic/agent',
        NODE_OPTIONS: '--trace-warnings',
        ELECTRON_RUN_AS_NODE: '1',
        ELECTRON_NO_ATTACH_CONSOLE: '1',
        TERM_PROGRAM: 'OtherTerm',
        TERM_PROGRAM_VERSION: '9',
        TERM_SESSION_ID: 'x',
        COLORTERM: 'truecolor',
        LC_TERMINAL: 'iTerm2',
        TMUX: '/tmp/tmux-1/default,1,0',
        TMUX_PANE: '%1',
        GHOSTTY_RESOURCES_DIR: '/synthetic/ghostty',
        ITERM_SESSION_ID: 'w0',
        VSCODE_INJECTION: '1',
        KITTY_WINDOW_ID: '1',
        WEZTERM_PANE: '1',
        PWD: '/somewhere/else',
        OLDPWD: '/before',
        SHLVL: '3',
        _: '/usr/bin/open',
        COLUMNS: '80',
        LINES: '24',
      },
    },
  )
  for (const key of [
    'ELECTRON_RUN_AS_NODE',
    'ELECTRON_NO_ATTACH_CONSOLE',
    'TERM_PROGRAM_VERSION',
    'TERM_SESSION_ID',
    'LC_TERMINAL',
    'TMUX',
    'TMUX_PANE',
    'GHOSTTY_RESOURCES_DIR',
    'ITERM_SESSION_ID',
    'VSCODE_INJECTION',
    'KITTY_WINDOW_ID',
    'WEZTERM_PANE',
    'PWD',
    'OLDPWD',
    'SHLVL',
    '_',
    'COLUMNS',
    'LINES',
  ])
    assert.equal(launch.env[key], undefined, key)
  assert.equal(launch.env.HOME, '/synthetic/user')
  assert.equal(launch.env.PATH, '/custom/bin:/bin')
  assert.equal(launch.env.SSH_AUTH_SOCK, '/synthetic/agent')
  assert.equal(launch.env.NODE_OPTIONS, '--trace-warnings')
  assert.equal(launch.env.LANG, 'fr_FR.UTF-8')
  assert.equal(launch.env.TERM, 'xterm-256color')
  // Inherited identity is replaced by Potty's own, never passed through.
  assert.equal(launch.env.TERM_PROGRAM, 'potty')
  assert.equal(launch.env.COLORTERM, 'truecolor')
})

test('a user launch supplies a UTF-8 locale only when the inherited environment has none', () => {
  const launch = (environment, platform) =>
    createShellLaunch(
      { mode: 'user', executable: '/bin/bash' },
      {
        directory: '/synthetic/state',
        platform,
        environment: { HOME: '/synthetic/user', ...environment },
      },
    ).env
  assert.equal(launch({}, 'darwin').LANG, 'en_US.UTF-8')
  assert.equal(launch({ LANG: '' }, 'darwin').LANG, 'en_US.UTF-8')
  assert.equal(launch({}, 'linux').LANG, 'C.UTF-8')
  assert.equal(launch({ LANG: 'de_DE.UTF-8' }, 'darwin').LANG, 'de_DE.UTF-8')
  for (const key of ['LC_ALL', 'LC_CTYPE']) {
    const env = launch({ [key]: 'ja_JP.UTF-8' }, 'darwin')
    assert.equal(env.LANG, undefined, key)
    assert.equal(env[key], 'ja_JP.UTF-8')
  }
})

test('the locale fallback makes Bash count a multibyte character as one character', () => {
  const directory = mkdtempSync(join(os.tmpdir(), 'potty-locale-'))
  try {
    const launch = createShellLaunch(
      { mode: 'user', executable: '/bin/bash' },
      {
        directory: '/synthetic/state',
        environment: { HOME: directory, PATH: '/usr/bin:/bin' },
      },
    )
    const result = spawnSync(
      launch.executable,
      ['--noprofile', '--norc', '-c', 'x=é; printf "LEN:%s\\n" "${#x}"'],
      { cwd: directory, env: launch.env, encoding: 'utf8', timeout: 5000 },
    )
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'LEN:1\n')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('both modes declare a padding-free xterm baseline and identify themselves through the environment', (t) => {
  for (const profile of [
    { mode: 'clean' },
    { mode: 'user', executable: '/bin/bash' },
  ]) {
    const env = createShellLaunch(profile, {
      directory: '/synthetic/state',
      environment: { HOME: '/synthetic/user', TERM: 'vt100', COLORTERM: '' },
    }).env
    assert.equal(env.TERM, 'xterm-256color')
    assert.equal(env.COLORTERM, 'truecolor')
    assert.equal(env.TERM_PROGRAM, 'potty')
  }
  // Programs such as Neovim print terminfo padding like $<2> literally.
  const info = spawnSync('infocmp', ['-1', 'xterm-256color'], {
    encoding: 'utf8',
  })
  if (info.error?.code === 'ENOENT') return t.skip('infocmp is not installed')
  assert.equal(info.status, 0, info.stderr)
  const padded = info.stdout
    .split('\n')
    .filter((line) => line.includes('$<') && !line.trim().startsWith('flash='))
  assert.deepEqual(padded, [])
})
