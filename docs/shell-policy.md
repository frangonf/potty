# Shell selection policy

## Decision

The product defaults to the effective user's configured shell.
An explicit executable path takes precedence over that default.
The development plugin and core testbench keep a separate clean mode.

These choices do not change the OS account's shell setting.
They do not create a test user or change process privileges.

## Current implementation

`packages/sidecar/src/shell.ts` selects the executable and builds the launch policy.
The selector itself does not start a process or read shell configuration files.

The source Obsidian plugin has two shell environments:

| Setting           | Behavior                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------ |
| User shell        | Default. Account shell or override, real HOME, inherited environment, normal startup files |
| Clean environment | Fixed Bash, private HOME/TMP/XDG directories, PATH `/usr/bin:/bin`, no startup files       |

Both run as the current OS user. Clean mode reduces configuration interference.
It is not a filesystem sandbox.

Settings are saved with the plugin and apply to new sessions only.

The normal plugin keeps its private state outside the vault, where sync services cannot see it.
On every platform, the state root is `$XDG_STATE_HOME/potty`, or `~/.local/state/potty` when that variable is unset or relative.
On macOS the variable comes from Obsidian's environment, so a value set only in shell startup files does not apply.

Each vault and plugin folder pair gets `vaults/<id>`, where `<id>` is the first 16 hex digits of a SHA-256 of their real paths.
That folder holds the IPC socket and the clean-mode HOME, TMP, and XDG directories.
Potty's own folders must be private (`0700`) and owned by the current user.
A state path too long for a Unix socket is an error, not a fallback.
State folders are not yet removed when a vault is deleted.
The guarded diagnostic keeps using its fixture directory.
Reattaching to a live session keeps its original shell and profile.
The pane reports the attached shell's mode and executable.
The guarded diagnostic entry is locked to clean mode and disables both controls.

These profiles were [deployed to the approved synthetic vault](history/obsidian-local-dev.md#shell-profiles-deployment-2026-11-12) on 2026-11-12.
Live profile acceptance remains open. The automated settings tests use an Obsidian API test double, not live Obsidian.

## Selection order

| Mode                                  | Selection                 | Account lookup         |
| ------------------------------------- | ------------------------- | ---------------------- |
| `user`, with an explicit `executable` | Use that exact path       | No                     |
| `user`, without an override           | Use `os.userInfo().shell` | Yes                    |
| `clean`                               | Use `/bin/bash`           | No Node account lookup |

The default mode is `user`.
`os.userInfo()` provides the shell for the effective OS user.
An inherited `SHELL` environment variable does not replace that account value.
A GUI application's inherited environment can contain an old or unrelated shell value.

Examples of the selection API:

```js
import { resolveShell } from './dist/runtime/packages/sidecar/shell.mjs'

resolveShell()
resolveShell({ executable: '/bin/zsh' })
resolveShell({ mode: 'clean' })
```

The result contains `executable`, `mode`, and `source`.
The source is `account`, `override`, or `clean`.
These examples select paths. They do not launch shells.

## Validation and failure

The selected executable must have an absolute path.
It must identify an executable file.
Executable symlinks are permitted. The selector keeps the configured path.
Paths with spaces remain one executable path.

The selector does not parse command strings, arguments, pipes, or redirections.
For example, `/bin/bash -i` is not split into a path and an argument.
The selector treats it as one literal path and validates that file.

Invalid configuration, unknown modes, and unknown options produce errors.
A missing account shell or invalid override also produces an error.
There is no silent fallback to Bash in user mode.
Clean mode rejects executable overrides.

The OS can still refuse execution after validation.
Future launch code must report that failure without switching shells.

## Launch policy

| Shell                                                | Arguments                     |
| ---------------------------------------------------- | ----------------------------- |
| Clean Bash                                           | `--noprofile --norc +H -i`    |
| User mode, file name `bash`, `zsh`, `fish`, or `ksh` | `-l -i`                       |
| User mode, any other file name                       | None. The PTY supplies a TTY. |

User mode loads normal login and interactive startup files, and it can save history.
Recognition uses the exact file name. A versioned or wrapped name receives no flags.

The user environment is a copy of the Obsidian process environment, with HOME from OS account metadata.
The host captures it once, when the plugin starts its manager.
It travels over the private host-to-manager pipe and then to the session worker.
The bundled Node processes keep their own minimal startup environment.
A shell variable such as `NODE_OPTIONS` therefore cannot change or break the sidecar.

Before launch, user mode removes variables that describe Obsidian's process or another terminal:

- Prefixes `ELECTRON_`, `GHOSTTY_`, `ITERM_`, `KITTY_`, `VSCODE_`, and `WEZTERM_`.
- `TERM_PROGRAM`, `TERM_PROGRAM_VERSION`, `TERM_SESSION_ID`, `COLORTERM`, `LC_TERMINAL`, `LC_TERMINAL_VERSION`, `TMUX`, `TMUX_PANE`, and `STY`.
- Stale shell state: `PWD`, `OLDPWD`, `SHLVL`, `_`, `COLUMNS`, and `LINES`.

For example, an inherited `ELECTRON_RUN_AS_NODE` would break Electron-based CLIs, and an inherited `TMUX` would make tmux refuse to start.
All other variables pass through unchanged. The list is not based on a live dump of Obsidian's environment.

If none of `LC_ALL`, `LC_CTYPE`, or `LANG` is set, user mode sets `LANG`.
It uses `en_US.UTF-8` on macOS and `C.UTF-8` elsewhere.
Apps launched from the Dock often have no locale, and shells then use the C locale.
An existing locale value is never replaced.

Both modes set `SHELL` to the selected executable and use this terminal declaration:

| Variable       | Value            | Purpose                                         |
| -------------- | ---------------- | ----------------------------------------------- |
| `TERM`         | `xterm-256color` | Compatibility baseline present on every system  |
| `COLORTERM`    | `truecolor`      | 24-bit color, which the renderer draws          |
| `TERM_PROGRAM` | `potty`          | Identifies the terminal without a terminfo file |

Potty does not ship or depend on a custom terminfo entry.
Following kitty's position that terminfo is a broken design, capabilities should be advertised through the environment and discovered by querying the terminal.
`TERM` is only a widely installed baseline.

The earlier `TERM=vt100` broke full-screen programs.
Its terminfo entry contains padding such as `$<2>`, and Neovim printed those strings as text.
`xterm-256color` has padding only in the visual bell (`flash`), which a test guards.

Query replies (XTVERSION, DA1, XTGETTCAP, DECRQM, OSC 10/11, DSR) are not yet sent.
The engine binding exposes no reply callback. Refer to the next-work list.

## Clean test mode

The guarded worker explicitly selects `clean` mode.
A socket client cannot select user mode or supply a different executable there.
Clean Bash starts in the vault with test-owned HOME, TMP, and XDG directories.
Its PATH remains `/usr/bin:/bin`. It keeps history disabled.

The shell runs as the same OS user as the sidecar.
A synthetic HOME is not a filesystem sandbox.
Refer to [testing safety](testing-safety.md).

## Verification

On 2026-11-12, after the shell-profile change, the full suite passed 75 tests on macOS arm64.
The fresh core testbench passed 40 tests.
Formatting, TypeScript, and tool-version checks also passed.
Reports are in `.potty-dev/run-D33Pfv/reports/`.
These ignored artifacts are local test evidence.

Profile tests use a real PTY with synthetic Bash startup files.
They verify user-environment delivery, login-profile loading, clean-mode exclusion of those files and variables, and UID preservation.
They verify that Node startup stays separate from the shell environment, that reattachment keeps the original profile, and that a malformed private launch configuration exits promptly.

Selection tests substitute synthetic account metadata.
They create executable fixtures instead of copying personal configuration.
They verify account selection, explicit overrides, paths with spaces, symlinks, and invalid paths.
They also verify that clean mode skips the Node account lookup.

A real PTY test supplies synthetic Bash startup files that would stop the shell if loaded.
The clean worker skips those files and returns the expected output.
The test also verifies that the child keeps the current UID.

## Next work

Complete live acceptance of the settings and both modes in the synthetic vault.
Confirm the removed-variable list against the shell environment seen in live Obsidian.
Define cleanup for state folders whose vault no longer exists.
Answer terminal queries so programs can discover capabilities without terminfo. This needs a reply path from the engine.
Add mode-aware keyboard encoding, cursor shape, bracketed paste, mouse input, and scrollback for full-screen programs such as Neovim.
Use synthetic configuration for automated tests.
Do not automatically change or load the user's personal configuration.

Windows shell selection requires a separate design.
The current PTY and socket prototype supports Unix only.

## Reference

[Node.js `os.userInfo()`](https://nodejs.org/docs/latest-v26.x/api/os.html#osuserinfooptions)
returns the effective user's account information.
On Windows, its `shell` value is `null`.
