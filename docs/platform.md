# Potty Platform 1.0

**Private Linux x64 candidate 1.0.0-rc.1 · 2026-12-12**

A project directory identifies a workspace. A local manager owns the sessions.
Each worker runs a PTY and a Ghostty engine. A client can leave and return while
the shell stays alive. The CLI, desktop and browser work without Obsidian.

## Try a handoff

Verify the archive against the maintainer's checksum before extraction. In the
extracted platform directory, run `sha256sum -c SHA256SUMS` and add the absolute
path of `bin` to your PATH. Keep the directory together. The tarball supplies Node.
The desktop window needs GTK 3 and WebKitGTK 4.1 on the host. The CLI and web
gateway work without either library.

Open two terminals in the same **disposable project directory**.

1. In terminal A, run `potty serve --clean`. Wait for the serving message.
   Leave it running. The clean shell skips personal startup files but has
   your account's filesystem permissions.
2. In terminal B, run `potty new --name demo` and `potty attach demo`.
   In the shell, run `echo $$` and remember the PID. Press Ctrl+] to detach.
3. Run `potty desktop` or `potty web` in B. For web, open the printed private
   link on this machine. Select **demo** and run `echo $$` again. Expect the
   same PID. In a third terminal, `potty watch demo` should show new output
   without accepting input. Press Ctrl+] to leave the viewer.
4. Save your work and detach. Close the window or press Ctrl+C in the gateway
   terminal. Run `potty list`, then `potty stop --yes` to end **all** sessions
   in this test project. The foreground server in A should exit.

Use `--project DIR` to select a directory from elsewhere. In a source checkout,
use `pnpm potty` in the development shell and specify the disposable project
explicitly. Run `pnpm build:desktop` before trying the source window.

## Session rules

- `potty` opens an interactive shell here. `potty DIR` opens one in DIR.
  The default profile can load the account shell's startup files. Use
  `--shell /absolute/path` to override the shell. A client requesting
  `--clean` refuses a manager that permits user shells.
- When no manager exists, shell, new, desktop, run and ssh request a persistent
  manager. It can outlive the launcher. After the launcher leaves, the manager
  shuts down after 30 seconds with no sessions or connections. A gateway that
  starts its own foreground manager closes it on exit. Connecting to an existing
  manager preserves its lifetime. Running processes cannot survive a reboot.
- `potty list --json` includes session IDs. Use an ID when names collide.
  A standalone manager defaults to four sessions. It separately accepts up to
  eight concurrent client connections, including viewers and CLI requests.
  One client controls each session. Observers cannot type, resize, rename or end
  it. Selecting a busy shell in the window opens a viewer. Once the controller
  detaches, select the session again to take control.
- `potty kill NAME --yes` ends one detached session. `potty stop --yes` also
  ends active sessions and jobs. Closing a viewer does neither.
- The manager uses a private Unix socket under
  `$XDG_STATE_HOME/potty/projects/<hash>`, falling back to
  `~/.local/state/potty/projects/<hash>`. The key uses the canonical directory.
  An incompatible or stale endpoint causes an error. Verify its owner before
  attempting recovery.

## Change a project's session limit

Start with `potty serve --clean --session-limit 6`. In another terminal in
the same project, run `potty limit` to print the current value or
`potty limit 2` to change it while the manager runs. Both commands need a
running standalone manager and a free client connection. Use a matching CLI
and manager. Older clients may reject lists with more than four sessions.

Choose an integer from 1 to 8. Four is the default. Each shell or running
job takes one slot, including detached sessions. A viewer uses a client
connection without taking another session slot. Reducing the limit preserves
running processes and allows reattachment. At or above the limit, the web
client disables New shell and the manager rejects new launches.
The setting lasts until manager shutdown. The web gateway reports the
limit on refresh and exposes no management endpoint to change it.
The Obsidian adapter and guarded test fixture keep their existing limits.

## Jobs and SSH

```sh
potty run --name check -- /bin/sh -c 'printf "checking\n" && exit 7'
potty wait check
echo "$?"
potty jobs --json
```

Expect exit code 7. Arguments after `--` go directly to the executable. The
example explicitly requests a shell. Live jobs can be attached or watched.
Use [opt-in task capture](specs/job-transcripts.md) for non-sensitive plain text.
The manager keeps 32 recent job results in memory. The window shows the last
five. Use a unique name or the ID printed by `run`.

`potty ssh user@host` runs the system `/usr/bin/ssh` in a local PTY.
It requires a user manager and uses the user's OpenSSH configuration and
host verification. Potty supplies no remote agent or SSH server.

## History and visible output

Use `potty serve --clean --journal` at startup to retain the latest 64 session
summaries. `potty history --json` reads them even after shutdown. The journal
includes names, times and available exit results. A missing exit means unknown.
Choose names that reveal no secrets.

`potty record demo --output demo.jsonl` observes visible frames until Ctrl+C
or shell exit. `potty replay demo.jsonl` plays them in a terminal.
Add `--html demo.html` to create an offline viewer. Use fresh private paths
outside any shared project. Both outputs use exclusive creation with mode
`0600`. Visible text can contain secrets even when concealed cells are omitted.
Recording stops at 32 MiB. Replay rejects incomplete files. Frames can be
coalesced, so a recording cannot serve as an audit log.

## Hosts and embedding

**Protect the web link like a shell credential.** The gateway listens on an
ephemeral IPv4 loopback port and checks the host, origin and token. The page
takes the token from the URL fragment and clears the fragment. Keep the link
out of logs and shared browser profiles. Do not forward the port. The desktop
launcher passes its private link through a pipe to an ephemeral WebKit context.

The [private browser SDK](../packaging/SDK.md) exports the renderer, protocol
validators and a `potty-terminal` custom element. The embedding application
supplies a trusted transport. The local gateway accepts its own origin only.

Obsidian uses a separate `vaults` namespace. `potty --obsidian --project DIR list`
targets an already running v6 manager for the standard `.obsidian/plugins/potty`
path. This mode cannot launch the plugin manager or run standalone tasks.
Use plugin **1.0.0-rc.2** with this stack. The [older plugin archive](1.0-acceptance.md)
uses protocol v5. Keep each build intact. Follow [testing safety](testing-safety.md)
before any host test.

## Build and check

Use the [pinned development shell](development.md) and a trusted Linux x64
[portable deploy](portable-runtime.md). Provide a matching C compiler,
pkg-config, GTK 3 and WebKitGTK 4.1 development files, plus dpkg-deb.
The window smoke also requires Xvfb, xauth and dbus-run-session.
Use new output directories under an existing parent.

```sh
devenv tasks run potty:check
devenv test
devenv tasks run potty:bench
pnpm bench:desktop
pnpm package:linux /trusted/deploy "$PWD/dist/new"
pnpm package:sdk "$PWD/dist/new-sdk"
pnpm package:obsidian /trusted/deploy "$PWD/dist/new-plugin" 1.0.0-rc.2
bundle="$PWD/dist/new/potty-platform-1.0.0-rc.1-linux-x64"
pnpm bench:platform "$bundle"
nix-build --no-out-link nix/platform.nix --argstr bundle "$bundle"
```

Set `POTTY_VT_WASM` to the verified official small libghostty-vt 1.1.0 file
before packaging to match this candidate. Without it the wrapper supplies
1.0.2. The Nix derivation takes an extracted bundle and uses pinned Node for
the CLI and web gateway. It excludes the desktop binary. The Debian package
includes a launcher and desktop entry. The SDK command produces a directory
of private ES modules.

## Acceptance

Use the [cross-project review plan](review.md) for the current source
candidate, including opt-in [job transcripts](specs/job-transcripts.md).
This table records the earlier platform checks. Packaged artifacts require
a fresh build and checksum before testing the combined source.

| Area                | Evidence on Linux x64                                                                                                                | Still required                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Runtime             | 148 tests passed with 1.1.0 selected for adapter probes. The separate synthetic bench passed 70 tests.                               | Soak, resource budgets and broader terminal compatibility                                                          |
| CLI and web         | Clean foreground PTYs, same-PID reattach, observer restrictions, loopback transport, job exit status and replay contracts            | Physical keyboard, IME, mouse, clipboard, browser playback and an interactive coding workflow                      |
| Desktop             | A separate test binary on Xvfb drove WebKit with synthetic key events and displayed shell output                                     | Production window on a real display, focus, scaling, accessibility and client handoff                              |
| Packaging           | Extracted tarball, unpacked Debian payload and local Nix build started a shell and completed a job. Browser modules loaded in tests. | Clean-machine install, upgrade, removal, signing and an independent SDK consumer                                   |
| Obsidian            | Relocated simulated host with clean PTYs, session reattach and tmux                                                                  | Current plugin in the approved synthetic vault with a physical keyboard                                            |
| Lifetime and remote | Foreground manager tests and local command execution                                                                                 | Persistent lifecycle, restart and crash tests on an approved isolated machine. Live SSH with an approved test host |
| Distribution        | Private local artifacts and checksums                                                                                                | License and provenance review, dependency update policy, target decisions and validation beyond Linux x64          |

Keep the candidate private until review. No installer ran on the development
machine. The automated checks use synthetic state and do not open Obsidian.
