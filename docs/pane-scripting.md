# Local terminal-browser panes

Use `potty panes` when you trust the chosen programs, project and other
processes running as your account. It starts a separate foreground manager
and up to two host PTYs. Other Potty sessions are outside this workspace.
Normal launches create no scripting socket. The desktop and web gateways,
browser guests, SSH and recovery commands have no switch for this feature.

## Start a private pair

Use a matching local build. Supply the absolute path to the executable you
reviewed. A regular shell starts in the selected directory with clean Bash
settings and a temporary home. Executable paths may not contain `=`.
The CLI displays terminal **text**. Its
renderer cannot show graphical page content.

```sh
potty panes --project /path/to/project --terminal-browser /opt/browser/bin/terminal-browser
```

In this shell, `terminal-browser --split right` requests the second pane.
The other directions are `left`, `up` and `down`. `Ctrl+\` switches panes
and `Ctrl+]` ends the whole pair. Exiting the browser returns to the
primary pane. Exiting the primary program ends the workspace.

For a trusted coding agent, give an absolute program path and literal
arguments after `--`. Add `--allow-input` only if processes with socket
access may paste text into that agent and trigger its clipboard shortcut.

```sh
potty panes --terminal-browser /opt/browser/bin/terminal-browser \
  --allow-input -- /opt/agent/bin/agent
```

The input grant lasts for this run and follows the primary PTY, including
programs it starts. Never grant it to a shell. Keep secrets out of arguments.
The clean environment omits personal configuration and credentials. It does
not isolate files, processes or networking from programs you launch.
Temporary home and configuration files are removed on normal shutdown.
Files written in the project persist. Independently daemonized programs
may outlive their PTY.

## Socket contract

Each primary or split process receives its own
`TERMINAL_BROWSER_TERMINAL_SOCKET`. Potty creates a private owner-only
directory (`0700`) and sockets (`0600`), checking type, owner and mode again
on connection. Unix permissions cannot distinguish trusted processes
from others with the same UID. Treat socket access as authority over this
pair. Do not share or forward the paths.

The [terminal-browser protocol](https://github.com/zenbu-labs/terminal-browser#implementing-the-api-in-your-terminal)
uses one UTF-8 JSON request and one reply per connection, each terminated
by a newline. Send `hello` with `protocol: 1` and check the advertised methods.
Requests include `id`, `method`, `params` and `caller` with a positive `pid`
and absolute `cwd`. A response echoes `id` and contains either `result` or
`error.message`. Each endpoint allows eight connections at once, 32 KiB per
line and 6.5 seconds per exchange.

| Method           | Scope                                                                                                                                                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getCurrentPane` | A matching PTY in this pair, otherwise the pane that supplied the socket. Caller PID grants no authority.                                                                                                               |
| `listPanes`      | Live pane IDs in a shared tab, TTY when known, and initial executable basename. Foreground changes and command arguments stay private.                                                                                  |
| `neighbor`       | The adjacent pane in the requested direction, or null.                                                                                                                                                                  |
| `focusPane`      | Select a live pane within the same pair.                                                                                                                                                                                |
| `split`          | Primary endpoint only, one live browser at a time. Use the approved executable, `open` and matching `--split-dir`, plus `--parent-tty` if supplied and verified. Only canonical directories within the project qualify. |
| `sendText`       | With explicit permission, queue up to 16 KiB of UTF-8 text through the agent's normal paste policy. Terminal control sequences are refused.                                                                             |
| `pasteKey`       | With the same permission, queue literal Ctrl+V (`0x16`) to the agent. Potty does not read the clipboard.                                                                                                                |

A successful input reply acknowledges queueing. It does not confirm that
the application accepted or acted on input. A terminal may reject multiline
paste without bracketed paste mode. A split accepts a fraction from 0.2 to
0.95 or a null default of one half, subject to the renderer's minimum size.
The launch uses literal arguments. Additional URLs, arbitrary commands,
shell fragments, environment overrides, SSH flags and daemon attach
requests are outside the approved split.

## Verification

Run `pnpm build:runtime` and
`node --test testbench/pane-socket.test.ts testbench/pane-workspace.test.ts`.
These tests use private temporary directories, synthetic executables and
real PTYs. They do not install or launch terminal-browser or a desktop app.
