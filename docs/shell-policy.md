# Shell selection policy

## Decision

The product defaults to the effective user's configured shell.
An explicit executable path takes precedence over that default.
The development plugin and core testbench keep a separate clean mode.

These choices do not change the OS account's shell setting.
They do not create a test user or change process privileges.

## Current implementation

`packages/sidecar/shell.mjs` implements executable selection.
The guarded session worker uses this selector in clean mode.
The selector does not start a process or read shell configuration files.

Normal product launch and a shell-settings UI remain unimplemented.
The installed test pane still uses clean Bash.
This change does not load personal configuration into that pane.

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

## Clean test mode

The guarded worker explicitly selects `clean` mode.
A client request cannot select user mode or supply a different executable.
The worker keeps its existing launch arguments:

```sh
/bin/bash --noprofile --norc +H -i
```

It starts in the synthetic vault and keeps the test-owned HOME, TMP, and XDG directories.
Its PATH remains `/usr/bin:/bin`. It keeps history disabled.
The worker does not inherit the product's account-shell default.

The shell runs as the same OS user as the sidecar.
A synthetic HOME is not a filesystem sandbox.
Refer to [testing safety](testing-safety.md).

## Verification

On 2026-11-12, the full suite passed 64 tests on macOS arm64.
The fresh core testbench passed 36 tests.
Formatting, TypeScript, and tool-version checks also passed.
Reports are in `.potty-dev/run-vPUqjT/reports/`.
These ignored artifacts are local test evidence.

Selection tests substitute synthetic account metadata.
They create executable fixtures instead of copying personal configuration.
They verify account selection, explicit overrides, paths with spaces, symlinks, and invalid paths.
They also verify that clean mode skips the Node account lookup.

A real PTY test supplies synthetic Bash startup files that would stop the shell if loaded.
The clean worker skips those files and returns the expected output.
The test also verifies that the child keeps the current UID.

## Next work

Add the shell choice to product settings and the normal launch path.
Keep the guarded development path in clean mode.
Treat login flags, startup-file behavior, and environment inheritance as separate choices.
Document and test those choices before enabling a personal shell environment.
Use synthetic configuration for automated tests.
Do not automatically change or load the user's personal configuration.

Windows shell selection requires a separate design.
The current PTY and socket prototype supports Unix only.

## Reference

[Node.js `os.userInfo()`](https://nodejs.org/docs/latest-v26.x/api/os.html#osuserinfooptions)
returns the effective user's account information.
On Windows, its `shell` value is `null`.
