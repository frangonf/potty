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
The CLI displays text by default and marks hidden images in the status row.

```sh
potty panes --project /path/to/project --terminal-browser /opt/browser/bin/terminal-browser
```

In this shell, `terminal-browser --split right` requests the second pane.
The other directions are `left`, `up` and `down`. `Ctrl+\` switches panes
and `Ctrl+]` ends the whole pair. Exiting the browser returns to the
primary pane. Exiting the primary program ends the workspace.

## Images in a compatible terminal

Add `--kitty` to display images when the outer terminal supports the Kitty
graphics protocol. The flag applies only to `potty panes` and grants no
extra socket methods.

```sh
potty panes --project /path/to/project --terminal-browser /opt/browser/bin/terminal-browser --kitty
```

Potty validates the decoded pixels, clips to each pane and composites up to
three transparent layers around cell backgrounds and text. It uses a virtual
8×16 pixel cell with nearest-neighbor sampling. A different outer cell ratio
can leave margins or offset the images relative to the text. The CLI keeps
its keyboard controls and does not add mouse input. Use the embedded canvas
for pointer interaction and measured display geometry.

The CLI sends changed layers as fresh compressed inline RGBA with quiet
replies and no cursor movement. It never forwards an inner program's image
commands or probes the outer terminal. Unsupported terminals can silently
ignore the images. Within the alternate screen Potty chooses six random
consecutive image IDs and targets only its active IDs for deletion on
changes or exit. A collision with another writer is possible.

Each redraw permits 4,194,304 destination pixels across layers, the same
number of pixel samples counting overlaps, and 4 MiB of generated image
commands. If a frame exceeds a limit, Potty removes its previous images,
keeps the text and shows **Images hidden (limit)**. The next valid frame
can restore the images.

### Inside the Linux desktop

In a trusted project, open a local shell in [Potty desktop](platform.md).
Run the matching CLI inside that shell. Use its absolute path because a
clean shell has a limited search path.

```sh
/opt/potty/bin/potty panes --kitty --terminal-browser /opt/browser/bin/terminal-browser
```

At the new prompt run `terminal-browser --split right`. The desktop canvas
displays the pair inside one outer session. The private pair owns its own
socket. The desktop gateway carries the ordinary terminal screen and input
and has no pane commands. Use `Ctrl+\` to switch focus. The nested CLI
does not forward mouse events. Press `Ctrl+]` to end the pair and return
to the outer shell before closing the window. Closing the window alone can
leave the outer session and its foreground program running.

## Agent input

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

## Embedded canvas

The normal Obsidian adapter adds **Open private terminal-browser panes**.
The guarded diagnostic excludes this command. In an approved test environment,
open the dialog, enter absolute project and browser paths, and optionally
enter an agent as a JSON argument array. Review the trust statement and
select **Start private panes**. Agent input requires its own checkbox.
The dialog forwards each complete screen to the shared canvas renderer.
Close the dialog to end the private pair.

Opening the dialog starts no process. No grant, path or agent argument is
saved in plugin settings. The command keeps this workspace separate from
the vault manager and ordinary terminal tabs. It rejects the active vault,
its ancestors and descendants, and checks for `.obsidian` on project and
program paths. It checks both entered and resolved paths, and checks the
requested directory again before a split. These checks cover path selection.
They cannot sandbox an approved program or identify all custom vault layouts.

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
`node --test testbench/pane-*.test.*`.
These tests use private temporary directories, synthetic executables and
real PTYs, a second Potty VT to parse emitted graphics, and a simulated
adapter with a canvas harness. They do not install or launch terminal-browser
or a desktop app.

On Linux, `pnpm bench:desktop` runs the repo's test-only WebKitGTK window
under Xvfb with a private D-Bus session and a synthetic browser command.
It checks the split color in both the canvas and GTK screenshot, verifies
shell input after each return and checks that the socket directory is gone
and only the outer session remains. Installed clients, a physical display
and native Obsidian focus changes remain unverified.
