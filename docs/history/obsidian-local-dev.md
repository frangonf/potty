# Obsidian local development

> Historical evidence. Read [decisions](../decisions.md) for the current engine, [session limits](../session-limits.md) for current bounds and the [platform guide](../platform.md) for current packaging and open checks.

Status: the native diagnostic passed inside real Obsidian on 2026-11-06.
The installed test plugin also provides the first interactive terminal prototype.
The [session manager](session-prototype.md) has headless tests and was deployed to the approved synthetic vault on 2026-11-12.
The November 6 sections below describe an earlier version. Live reconnect acceptance remains open.
A [standalone test package and user checklist](phase-1-testing.md) are now available.
Neither version is a production terminal.
Vault checks prevent accidental targeting. They do not provide a filesystem boundary.

## What is ready

`testbench/obsidian/prepare.mjs` creates a fresh synthetic vault and installs the
`potty-diagnostic` development plugin there, leaving it disabled. It never opens
Obsidian, registers a vault, changes CLI registration, or copies personal settings.
The existing `pnpm test` includes its guard and lifecycle tests.

The generated plugin embeds the canonical vault path and fixture identity. It
refuses another vault on load and rechecks before each diagnostic and report write.
The bundled runtime and run directories must resolve to their expected paths.
The command runs only the fixed PTY and engine probe, with test-owned HOME/TMP/XDG paths,
a small environment, a 15-second deadline, and a 1 MiB output bound. Concurrent
diagnostic runs are refused; unloading the plugin aborts its active probe.
The **Open Potty terminal** command starts the experimental shell.
The installed November 6 version ends its shell on pane closure.
The current source keeps sessions across pane closure, but stops them on plugin unload.
App-restart persistence and detached services are not implemented.

Reports contain the fixture identity, host Node/Electron versions, probe runtime
metadata, native results, errors, and timestamps. A pass requires successful process
exit, PTY bytes, the known Unicode line, and bold styling. Node-only verification
has `host.electron: null`; it must not be presented as real Obsidian evidence.

## Approved local workflow (current)

The user has explicitly selected normal local Obsidian testing without a VM.
The guest instructions below are an optional future isolation workflow, not a
prerequisite for the current diagnostic. Prepare the vault at its final local path,
open that exact folder through Obsidian's vault picker once, and enable only the
approved Potty plugins there. The normal `potty` plugin was separately approved on November 12; see its deployment section below. CLI commands must name the registered test vault explicitly and
verify its returned canonical path before any action. Never use active-vault defaults.
No app-wide restart, crash, or persistence test is approved by this workflow.

Prepared fixture: `.potty-dev/run-ZcDVaY/vault` in the repository. Its identity is
`run-ZcDVaY`; the generated plugin embeds the full canonical path. Preparation and one-time registration are complete. The local registration has a machine-specific vault ID; an explicitly targeted CLI path query returned the exact
fixture path. Folder-path launching now opens this test vault. The user approved the first-open plugin trust prompt; the diagnostic is enabled
and its real Obsidian run passed. The installed
CLI responds through `/Volumes/Apps/Obsidian.app/Contents/MacOS/Obsidian`, but an
absolute path in `vault=` returned `Vault not found`. Official targeting uses a
registered vault name or ID. Do not edit global registration files to work around this.

## Recorded real Obsidian result

At `2026-11-06T22:09:41.183Z`, Obsidian 1.15.0 ran the diagnostic in the local
synthetic vault `run-ZcDVaY`. Host: Electron 43.8.4, Node 24.22.1, macOS arm64.
The plugin launched its copied official Node 26.13.0 runtime. The shell exited 0,
returned 26 PTY bytes, and Ghostty produced `Potty café 界` with the bold first cell.
The report has `status: passed`, no error, and empty stderr.

Evidence: `.potty-dev/run-ZcDVaY/reports/obsidian-31d2d838-0843-4565-9851-509dc22e2c9a.json`.
This is a local ignored artifact; retain it with the fixture. The command was invoked
through the official CLI with the verified test-vault ID. This establishes real
Obsidian host launch of the portable native diagnostic. It does not establish a
terminal UI, transport, interactive sessions, persistence, or restart behavior by
itself. The interactive follow-up has separate evidence below.
No VM was used; the user expressly approved local testing and plugin trust.

## Recorded first interactive prototype (2026-11-06)

This section describes the installed test plugin, not the new session manager.

Run **Potty Diagnostic: Open Potty terminal** from the command palette in the
verified test vault. The command opens or focuses one terminal tab. The host starts
bundled Node with private stdin/stdout pipes; the sidecar owns a Bash PTY and feeds
its bytes to Ghostty. The browser client draws styled cells on a canvas.

The shell starts in the test vault with test-owned HOME/TMP/XDG directories, a small
allowlisted environment, and no personal Bash startup files. It supports typed text,
Enter, Backspace, Tab, arrow keys, Ctrl+C, and pane resizing. Closing the pane or
unloading this plugin ends the session. Reopening starts a new shell. These guards
prevent accidental targeting; they do not restrict the shell's filesystem permissions.

Automated evidence: 39 tests pass, including actual native shell input/Unicode,
PTY resize, Ctrl+C recovery, fixture mismatch rejection, pipe-close cleanup of the
shell and a normal running job, host transport, and key encoding. Four workspace
TypeScript project checks pass; the prototype JavaScript is covered by behavioral
tests rather than those TypeScript checks. Checks used the packaged official Node
26.13.0; the devenv wrapper was not rerun for this iteration.

Live evidence so far: Obsidian opened the pane and launched its sidecar and shell.
Sending a fixed command through the pane's host transport returned `Potty café 界`
with bold green cells, and `stty size` matched the 36-row, 25-column engine snapshot.
A second live check resized the PTY to 20 rows by 88 columns, verified `stty size`,
interrupted `sleep` with Ctrl+C, and received `LIVE_INTERRUPT_OK` afterward.
Disabling only the test-vault plugin reaped both the recorded shell and sidecar PIDs;
the plugin was re-enabled afterward. Evidence is retained at
`.potty-dev/run-ZcDVaY/reports/interactive-cli-2026-11-06.json`.
This establishes the renderer-side transport/native path and plugin-unload cleanup,
not physical keyboard handling, visual correctness, or pane closure through the UI.
Those acceptance checks remain pending.
The [live acceptance table](session-prototype.md#live-acceptance) separates these checks from the new headless tests.

Limits: no paste, selection/copy, scrollback, mouse reporting, mode-aware keyboard
encoding, terminal query replies, reconnect, or persistence. Full-screen programs,
IME behavior, sustained output, and arbitrary detached descendants are not proven.
Use the installed iteration for basic shell testing only.

## Input-focus repair (2026-11-12)

The user reported that the installed pane did not accept typing.
The shell and sidecar were active.
A native Electron mouse event reproduced the focus failure.
The canvas handler focused the hidden textarea, but the browser's default click action then removed that focus.

The client now prevents the primary mouse-down default action before it focuses the input.
Secondary clicks keep their native behavior.
A regression test failed before this change and passed after it.

The installed test plugin received only this client change.
A scoped plugin reload reopened its pane in the verified vault.
The earlier shell and sidecar exited. Obsidian stayed running.
The new session manager remains undeployed.

Native Electron events verified click focus, printable text, Backspace, and Enter.
The Bash shell returned the fixed marker `POTTY_INPUT_OK`.
This is an automated native-input test, not a physical-keyboard acceptance result.
User confirmation and visual acceptance remain open.
Evidence: `.potty-dev/run-ZcDVaY/reports/input-focus-fix-2026-11-12.json`.

## Session manager readiness before deployment (2026-11-12)

This section records the earlier readiness attempts. Deployment followed later that day,
as recorded in [Shell profiles deployment](#shell-profiles-deployment-2026-11-12).

The new manager separates pane lifetime from session lifetime.
Pane closure detaches the connection. Pane reopening attaches to the same live shell.
Plugin unload stops the manager and its workers.
A Unix socket, version handshake, message validation, and queue limits protect the transport.
Refer to the [prototype contract](session-prototype.md) for its limits and test coverage.

These changes passed headless tests. They have not run inside Obsidian.
The installed fixture still contains the earlier prototype.
Do not copy the new files there or run persistence tests without the required approval.
Physical-keyboard and visual acceptance remain open.

On 2026-11-12, the fixture path and identity passed filesystem checks.
The explicitly targeted CLI query returned no path, although its exit code was 0.
Runtime targeting could not be verified. No UI commands followed that query.
The new manager was not deployed.
Evidence: `.potty-dev/run-ZcDVaY/reports/acceptance-readiness-2026-11-12.json`.
Do not infer the cause from this empty response. Do not fall back to the active vault.

A later query on 2026-11-12 used a temporary PTY and returned the exact test-vault path.
The non-PTY query still returned no output.
On this host, use an interactive terminal or PTY for CLI queries.
Verify the returned path before plugin commands.

After that verification, `potty-diagnostic:open-terminal` opened the installed prototype pane.
A read-only query confirmed its shell, sidecar, and a 58-column, 37-row snapshot.
The new session manager was not deployed. Obsidian was not restarted.
This result establishes pane startup, not physical-keyboard or visual acceptance.
Evidence: `.potty-dev/run-ZcDVaY/reports/reopen-cli-2026-11-12.json`.

## Shell profiles deployment (2026-11-12)

The current source is deployed to the verified fixture `run-ZcDVaY` as two plugins:

| Plugin                                | View                  | Shell                              | State                          |
| ------------------------------------- | --------------------- | ---------------------------------- | ------------------------------ |
| Potty Diagnostic (`potty-diagnostic`) | `potty-test-terminal` | Clean Bash only; settings disabled | Fixture directory              |
| Potty (`potty`)                       | `potty-terminal`      | User shell by default              | `~/.local/state/potty/vaults/` |

Both use the session manager, so pane closure keeps the shell and reopening reattaches.
The normal plugin reuses the fixture's verified Node 26.13.0 runtime and native modules.
The user approved the normal plugin and its use of the real account shell.

Before enabling, a clean-mode smoke test ran from the deployed normal plugin through the host, manager, worker, and PTY.
It returned the expected shell output, with state outside the vault.
The diagnostic was reloaded and the normal plugin enabled through the vault-targeted CLI.
A read-only query confirmed both plugins loaded, with no manager or shell started.
Replaced files are kept in `.potty-dev/run-ZcDVaY/reports/pre-shell-profiles-2026-11-12/`.

The first enable failed. Obsidian evaluates `main.js` without a file path, so a relative `require` cannot resolve.
The normal entry now finds its folder from the manifest. A test loads it the same way.

`plugin:reload` re-runs `main.js`, but Obsidian kept the plugin's other modules cached, so a reload ran stale code.
Both entries now clear their own plugin folder's modules from Node's module cache before loading.
Obsidian's plugin `require` has no `.cache`, so they use `require('module')._cache`. Native modules are not reloaded.
The normal plugin's state root is now `~/.local/state/potty` on every platform.

Live acceptance of these items is open:

1. **Potty Terminal: Open Potty terminal** starts your account shell. The status line shows "User shell" and its path.
2. Prompt, aliases, and PATH from your startup files are present.
3. `env | grep -E '^(ELECTRON_|TMUX)'` prints nothing; `printf '%s\n' "$TERM_PROGRAM"` prints `potty`; `locale` shows a UTF-8 value.
4. `echo café 界` renders correctly.
5. Close the tab and reopen it. The same shell returns with its screen.
6. Switch the setting to **Clean environment**. The open shell stays in user mode. After `exit` and reopen, the status line shows "Clean environment".
7. An invalid executable override produces an error, not a different shell.
8. In **Potty Diagnostic**, both settings are disabled and the terminal is clean Bash.
9. Disabling either plugin ends its shells.

New shells use `TERM=xterm-256color`, `COLORTERM=truecolor`, and `TERM_PROGRAM=potty`.
The first live Neovim test showed literal `$<2>` padding strings under the earlier `TERM=vt100`.

## Terminal font and Nerd Font icons (2026-11-12)

The canvas used `ui-monospace, SFMono-Regular, Menlo, monospace`, which has no Nerd Font icons.
Browsers do not fall back to an installed Nerd Font for these Private Use Area glyphs, so icons drew as identical missing-glyph boxes.

Both plugins now have a **Font family** setting. It applies to open terminals immediately.
The plugin lists installed fonts with the browser's Local Font Access API (`queryLocalFonts`), which Obsidian allows without a prompt.
The dropdown shows monospace families only, Nerd Font "Mono" families first.
**Automatic**, the default, uses the first installed Nerd Font Mono, else Obsidian's monospace font.
If the system cannot list fonts, a text field replaces the dropdown.
Every stack ends with `Symbols Nerd Font Mono`, then the earlier system fonts.
All cell backgrounds are drawn before glyphs, so a wide icon is not covered by the next cell.

Live check in the synthetic vault: 14 monospace families were detected, and Automatic chose `CaskaydiaMono Nerd Font Mono`.
Drawing five Nerd icons gave one identical pixel pattern with the old stack and five distinct patterns with the new one.

## Reopen the registered local test vault

```sh
open -a /Volumes/Apps/Obsidian.app "$PWD/.potty-dev/run-ZcDVaY/vault"
/Volumes/Apps/Obsidian.app/Contents/MacOS/Obsidian vault=VAULT_ID vault info=path
```

Run these from the repository root. Replace `VAULT_ID` with the ID that this
machine assigned to the fixture. The reported path must equal the test folder
above before any plugin command.

## Optional isolated guest workflow

Use a disposable macOS arm64 guest or separate test machine, following
[testing safety](../testing-safety.md). Tart is a candidate, not an installed or verified
part of this setup. The host system volume had about 22 GiB available on 2026-11-06;
`/Volumes/Apps` had about 296 GiB. Agree on VM location, tool, and resource budget
before downloading an OS image. A suggested budget is 4 CPUs, 8 GiB RAM, and an
80 GiB virtual disk, subject to available host memory and image requirements.

Before running the diagnostic:

1. Use a fresh guest account, official Obsidian installation (1.15.0 or newer for
   this manifest), and synthetic data only. Do not sign into real sync accounts.
2. Transfer only reviewed source, the verified portable bundle, and installers
   through a dedicated artifact disk. Never mount host home or vault directories.
   Copy artifacts into guest-local storage and detach transfer media before tests.
3. Disable guest networking and host directory, clipboard, USB, audio, and application
   control integration. Verify the actual hypervisor configuration; a renamed HOME,
   vault marker, or host-only network does not establish isolation.
4. Save a stopped-guest baseline. Verify isolation using synthetic canary data and
   guest mount/network inspection, without reading or hashing the real vault.
5. Record the guest OS, Obsidian installer/app versions, hypervisor version/config,
   and the artifact checksum. Do not claim isolation until these checks are recorded.

The normal Tart quick-start defaults do not establish this boundary. Its documented
network options and clipboard controls must be reviewed for the installed version;
this repo intentionally has no unverified automatic VM launcher.

## Build and load inside the guest

Use the portable runtime from the signed-archive procedure in
[portable-runtime.md](../portable-runtime.md), with `runtime/node`, `probes/runtime.mjs`,
and the packaged native dependencies. Review provenance before passing a bundle:
preparation checks paths, not whether executable code is trustworthy. All files in
that input bundle are copied. Use a dedicated package containing no personal data.

From the guest-local repository, using the bundle's absolute guest-local path:

```sh
/path/to/bundle/runtime/node testbench/obsidian/prepare.mjs /path/to/bundle
```

With the pinned development environment available, the equivalent command is:

```sh
pnpm bench:obsidian:prepare /path/to/bundle
```

The JSON output identifies the new vault and plugin directory. The preparer permits
no destination argument; deployment always creates a new fixture. Relative internal
package links are retained; absolute or escaping links are rejected. Moving a
prepared vault invalidates its binding: prepare again at its final guest location.
Keep failed preparation directories for inspection; there is no automatic deletion.

In the guest Obsidian, open exactly the printed vault using the vault picker, enable
community plugins, and enable **Potty Diagnostic**. Run **Potty Diagnostic: Run Potty
diagnostic** from the command palette. Inspect the notice and the new JSON report
under that run's `reports/`. Confirm `host.electron` is populated and compare the
reported vault with the printed path. Record Obsidian's app version separately.
A successful report establishes host launch and the native smoke check only.

For source changes, preparation defaults to a new fixture. During this approved
local iteration, assets were also updated only in the existing verified fixture,
then its plugin was reloaded through the explicitly targeted CLI. There is no
general-purpose existing-vault deployer or reload daemon. Always supply the test
vault ID as the first parameter, verify its resolved path and fixture marker, and
fail on mismatch. Never rely on current-directory or active-vault defaults.

## Verification limits

Tests exercise real filesystem guards and child processes. A small Obsidian API
fake verifies command registration and unload cancellation; it cannot prove the
real application's module loader or UI behavior. The native smoke shell is fixed
and short-lived; this is not a supervisor for arbitrary descendants or services.
These scripts are tested JavaScript, outside the workspace TypeScript check.
Same-user malicious filesystem races and malicious bundle contents are outside
the guard's threat model. A VM is needed if OS-level separation from personal files is required; the
currently approved local workflow does not provide that separation. The new source has headless reconnect tests.
Live reconnect and app-restart persistence require separate acceptance tests and approval.
Tests cover ordinary shell/job cleanup. They do not establish cleanup of arbitrary detached processes.

## Official references

- [Obsidian plugin development](https://docs.obsidian.md/Plugins/Getting%20started/Build%20a%20plugin)
- [Obsidian plugin permissions](https://obsidian.md/help/plugin-security)
- [Obsidian CLI targeting](https://obsidian.md/help/cli)
- [Tart quick start and image sizes](https://tart.run/quick-start/)
- [Tart runtime options](https://github.com/cirruslabs/tart/blob/main/Sources/tart/Commands/Run.swift)
