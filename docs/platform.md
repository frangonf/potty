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

See the [CLI reference](cli.md) for every command and option, and
[session limits](session-limits.md) for the enforced bounds.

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
  detaches, choose **Take control**. Selecting the watched session again
  only focuses the viewer.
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

For reviewed offline sort bundles use the separate
[`potty target` workflow](targets.md). It checks the destination and tool
before transferring the inputs. It does not open an interactive session.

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

## Recover a submitted job

Use a matching standalone CLI and manager. For a job whose result must
outlive the manager or the 32-entry history, request a durable receipt.

```sh
potty run --id auto -- /bin/sh -c 'exit 7'
potty status UUID
```

Replace `UUID` with the **receipt ID** printed to stderr before submission.
For automation, supply your own fresh lowercase UUID instead of `auto` and
save it before connecting. The manager reserves it before starting a worker
and refuses reuse in this project, even with different arguments. Stdout
still gives the **session ID** for `wait`, `watch` and `result`.

After a lost connection, query the same project and state directory.
`status` prints JSON with both IDs. A live manager can confirm `running`.
A saved result reports `exited` with an exit code or `signaled` with a
signal number. An incomplete reservation reports `unknown`, including
when a worker failed without a reliable result. A missing record or an
inaccessible manager can also leave the outcome uncertain. Check the
effects before attempting another run. A new ID allows a new launch.

Only jobs using `--id` write to `jobs.sqlite` in the private project state
directory. It holds up to 4,096 pairs of IDs and results. Names, arguments
and transcripts are excluded. Once full, it refuses new reservations.
Removing the file also removes duplicate protection. The independent
`potty target` command uses its own IDs and storage.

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

For an explicitly trusted local terminal-browser session, see
[pane scripting](pane-scripting.md). The optional socket controls only its
own foreground pair. The web gateway cannot enable or operate that socket.

**Protect the web link like a shell credential.** The gateway listens on an
ephemeral IPv4 loopback port and checks the host, origin and token. The page
takes the token from the URL fragment and clears the fragment. Keep the link
out of logs and shared browser profiles. To reach it from another device,
use the [same-port SSH loopback tunnel](../packages/session/README.md#connect-a-separate-app-or-device).
Never bind the gateway or tunnel to a public or LAN interface. The desktop
launcher passes its private link through a pipe to an ephemeral WebKit context.

The [private browser SDK](../packaging/SDK.md) exports the renderer, protocol
validators and a `potty-terminal` custom element. The embedding application
supplies a trusted transport. By default the gateway accepts its own origin
only. Use `--app-origin` to allow one additional trusted HTTPS or localhost
origin. Both origins still require the private token.

Obsidian uses a separate `vaults` namespace. `potty --obsidian --project DIR list`
targets an already running manager with the same [`wire.VERSION`](../packages/protocol/src/wire.ts) for the standard `.obsidian/plugins/potty`
path. This mode cannot launch the plugin manager or run standalone tasks.
Use plugin **1.0.0-rc.2** with this stack. The [older plugin archive](history/1.0-acceptance.md)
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

The pinned wrapper bundles the official small libghostty-vt 1.1.0 module.
`POTTY_VT_WASM` can name a separately verified copy of the same file. The Nix derivation takes an extracted bundle and uses pinned Node for
the CLI and web gateway. It excludes the desktop binary. The Debian package
includes a launcher and desktop entry. The SDK command produces a directory
of private ES modules.

`pnpm package:linux` creates a private output directory (mode `0700`).
Inside both archives, directories and executables use `0755` and regular
data files use `0644`. The builder sets archive ownership to root and uses
`SOURCE_DATE_EPOCH` for timestamps, defaulting to the Unix epoch.

### Rehearse the private Linux archives

Run `pnpm bench:artifacts` in the Linux x64 development shell with GNU tar,
a compatible Chromium and the locked dependencies. As in `pnpm bench:clients`,
the command verifies the pinned official Node archive and uses an offline
sidecar deployment. Set `POTTY_NODE_ARCHIVE` to an already downloaded archive
to avoid fetching Node.

The rehearsal builds the CLI/web and browser SDK under both `0022` and
`0077`. It checks the unarchived executables and every manifest entry,
normalizes tar metadata and compares archive digests across the two builds.
It extracts the newly built archives into a fresh private directory and
checks the exact file set, content and executable modes again.

A clean foreground project passes a variable from a CLI PTY to Chromium.
The extracted SDK watches the same shell and refuses writes and resizes.
A captured job returns 9 and its receipt remains readable after an explicit
stop. The command keeps the two archives and
`.potty-dev/run-*/reports/artifacts.json` locally. The Linux client suite
runs the same rehearsal with temporary output.

The Linux desktop CI job runs `pnpm bench:artifacts --desktop` to check the
production tarball and Debian package. This uses the same Node archive and offline deploy
with the Linux build tools listed above. It needs no display or Chromium.
It compares both packages across the two masks, checks member permissions,
ownership and checksums, and verifies the Debian launcher and desktop entry.
The CLI smoke test uses the extracted package in a temporary project. It
starts a clean foreground server, opens a PTY, runs a job and stops the server.
The command removes the temporary packages and keeps
`.potty-dev/run-*/reports/linux-package.json`. It never installs the package
or opens the desktop window.

On GitHub Actions the two checks log the digest reports with their
revision and environment. The packages and private fixtures stay on the
temporary runner. Check the recorded revision before comparing results.
Pull request workflows may build a test merge.

Use a clean checkout and keep diagnostic archives private. The comparison
checks reproducibility within one environment. Signing, independent
verification, a clean-machine upgrade and rollback, and redistribution
review still require separate evidence.

## Acceptance

Track the [1.0 release decision](../ROADMAP.md#10-release-decision) and
[open checks](https://github.com/frangonf/potty/milestone/1) for each target.

Follow the [testing guide](testing.md) and rebuild packages from the revision
under test. Verify the archive checksum before extraction and check the file
manifest afterward. Keep packaged builds private until the
[distribution checks](../THIRD_PARTY.md#before-distributing-builds) pass.
The [source publication checks](../THIRD_PARTY.md#source-publication) apply separately.

| Area          | Acceptance criteria                                                                                                                                                                                |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime       | Verify shell startup, PTY size, input and rendering under sustained output. Record latency and memory use with the workload.                                                                       |
| CLI and web   | Reattach the same shell, reject observer input and verify job status, [opt-in transcripts](specs/job-transcripts.md) and offline replay.                                                           |
| Linux desktop | Exercise the production window on a real display. Check focus, scaling, keyboard input, clipboard, accessibility and client handoff.                                                               |
| Obsidian      | In the approved synthetic vault, check keyboard input, IME, paste, selection, resizing, screen reader access and pane reopening.                                                                   |
| Lifetime      | Check foreground cleanup. Use an approved isolated machine for persistent sessions, app restart and crash recovery.                                                                                |
| Integrations  | Test an independent SDK consumer. Verify live SSH separately with an approved test host.                                                                                                           |
| Distribution  | Test clean installation, upgrade, rollback and removal on each target. Review signing, permissions, [third-party notices and source](../THIRD_PARTY.md) and the [update policy](update-policy.md). |

See [acceptance reports](../reports/acceptance/) for results by revision
and [GitHub Issues](https://github.com/frangonf/potty/issues) for follow-up work.
