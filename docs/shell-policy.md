# Shell selection policy

## Decision

The product defaults to the effective user's configured shell.
An explicit executable path takes precedence over that default.
The development plugin and core testbench keep a separate clean mode.

These choices do not change the OS account's shell setting.
They do not create a test user or change process privileges.

## Current implementation

`packages/sidecar/shell.mjs` selects the executable and builds the launch policy.
The selector itself does not start a process or read shell configuration files.

The source Obsidian plugin has two shell environments:

| Setting           | Behavior                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------ |
| User shell        | Default. Account shell or override, real HOME, inherited environment, normal startup files |
| Clean environment | Fixed Bash, private HOME/TMP/XDG directories, PATH `/usr/bin:/bin`, no startup files       |

Both run as the current OS user. Clean mode reduces configuration interference.
It is not a filesystem sandbox.

Settings are saved with the plugin and apply to new sessions only.
Reattaching to a live session keeps its original shell and profile.
The pane reports the attached shell's mode and executable.
The guarded diagnostic entry is locked to clean mode and disables both controls.

Nothing in this change has been deployed to the installed test pane.
The settings tests use an Obsidian API test double, not live Obsidian.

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
import { resolveShell } from './packages/sidecar/shell.mjs'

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

Both modes set `SHELL` to the selected executable and `TERM=vt100`.
The terminal declaration stays conservative until renderer and engine capabilities are verified.
Many user prompts and tools will show reduced or no color until then.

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

Deploy to the synthetic vault and complete live acceptance of the settings and both modes.
Decide where normal-plugin state lives. It currently uses `.potty-state/` inside the plugin directory, which sync services can see.
Review which Electron-specific variables the user environment should drop.
Decide whether user mode should supply a UTF-8 locale when the inherited environment has none.
Verify a richer `TERM` value against the engine and renderer.
Use synthetic configuration for automated tests.
Do not automatically change or load the user's personal configuration.

Windows shell selection requires a separate design.
The current PTY and socket prototype supports Unix only.

## Reference

[Node.js `os.userInfo()`](https://nodejs.org/docs/latest-v26.x/api/os.html#osuserinfooptions)
returns the effective user's account information.
On Windows, its `shell` value is `null`.
