# Obsidian local development

Status: the native diagnostic passed inside real Obsidian on 2026-11-06.
A first interactive terminal prototype is now available in the same guarded plugin.
It is not a production terminal or persistent-session manager. Nothing here proves absolute
safety. The vault checks prevent accidental targeting; a verified isolated guest
provides the filesystem boundary.

## What is ready

`testbench/obsidian/prepare.mjs` creates a fresh synthetic vault and installs the
`potty-diagnostic` development plugin there, leaving it disabled. It never opens
Obsidian, registers a vault, changes CLI registration, or copies personal settings.
The existing `pnpm test` includes its guard and lifecycle tests.

The generated plugin embeds the canonical vault path and fixture identity. It
refuses another vault on load and rechecks before each diagnostic and report write.
The bundled runtime and run directories must resolve to their expected paths.
The command runs only the fixed native probe, with test-owned HOME/TMP/XDG paths,
a small environment, a 15-second deadline, and a 1 MiB output bound. Concurrent
diagnostic runs are refused; unloading the plugin aborts its active probe.
The separate **Open Potty terminal** command starts the experimental shell described
below. Persistence and detached services are not implemented.

Reports contain the fixture identity, host Node/Electron versions, probe runtime
metadata, native results, errors, and timestamps. A pass requires successful process
exit, PTY bytes, the known Unicode line, and bold styling. Node-only verification
has `host.electron: null`; it must not be presented as real Obsidian evidence.

## Approved local workflow (current)

The user has explicitly selected normal local Obsidian testing without a VM.
The guest instructions below are an optional future isolation workflow, not a
prerequisite for the current diagnostic. Prepare the vault at its final local path,
open that exact folder through Obsidian's vault picker once, and enable only Potty
Diagnostic there. CLI commands must name the registered test vault explicitly and
verify its returned canonical path before any action. Never use active-vault defaults.
No app-wide restart, crash, or persistence test is approved by this workflow.

Prepared fixture: `.potty-dev/run-ZcDVaY/vault` in the repository. Its identity is
`run-ZcDVaY`; the generated plugin embeds the full canonical path. Preparation and one-time registration are complete. The registered vault ID is
`77285bc81bbda909`; an explicitly targeted CLI path query returned the exact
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

## Interactive prototype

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
Those acceptance checks remain pending while the Mac is locked.

Limits: no paste, selection/copy, scrollback, mouse reporting, mode-aware keyboard
encoding, terminal query replies, reconnect, or persistence. Full-screen programs,
IME behavior, sustained output, and arbitrary detached descendants are not proven.
Use this iteration for basic shell testing only.

## Reopen the registered local test vault

```sh
open -a /Volumes/Apps/Obsidian.app /Users/fran/Documents/Projects/github.com/frangonf/potty/.potty-dev/run-ZcDVaY/vault
/Volumes/Apps/Obsidian.app/Contents/MacOS/Obsidian vault=77285bc81bbda909 vault info=path
```

The reported path must equal the test folder above before any plugin command.
This ID belongs to this machine's registration; do not reuse it on another machine.

## Optional isolated guest workflow

Use a disposable macOS arm64 guest or separate test machine, following
[testing safety](testing-safety.md). Tart is a candidate, not an installed or verified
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
[portable-runtime.md](portable-runtime.md), with `runtime/node`, `probes/native.mjs`,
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
currently approved local workflow does not provide that separation. Restart,
reconnect, and persistence remain future implementation and separate acceptance
tests. Ordinary shell/job cleanup is tested; arbitrary detached processes are not
covered by that guarantee.

## Official references

- [Obsidian plugin development](https://docs.obsidian.md/Plugins/Getting%20started/Build%20a%20plugin)
- [Obsidian plugin permissions](https://obsidian.md/help/plugin-security)
- [Obsidian CLI targeting](https://obsidian.md/help/cli)
- [Tart quick start and image sizes](https://tart.run/quick-start/)
- [Tart runtime options](https://github.com/cirruslabs/tart/blob/main/Sources/tart/Commands/Run.swift)
