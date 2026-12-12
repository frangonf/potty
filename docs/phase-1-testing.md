# Phase 1 test handoff

## Status

2026-11-12: ready for user testing, **not Phase 1 complete**.
The production TypeScript entry points remain empty. The executable JavaScript
prototype has behavioral tests; it is not a finished terminal product.

Branch: `chore/finish-phase-1`, based on merged main `d7c9ac4`.
Worktree: `.claude/worktrees/finish-phase-1` in the main repository.

This work adds standalone offline packaging and a shared plugin source-file list.
It does not change the installed plugin, open/register Obsidian, read personal
startup files, or run app-wide lifecycle tests.
The existing fixture already received the session manager, shell profiles, and
font changes before this branch. All 13 runtime source/entry files were byte-compared
with the installed normal plugin and match. See [deployment history](obsidian-local-dev.md).

## December 12 follow-up

The existing PR head at `33d3578` passed 97 headless tests on Linux x64 with
Nix Node 26.13.0. The macOS evidence below predates the additional symlink test.
Rebuild before testing the updated preflight. It checks the runtime executable,
regular license file and dependency directories before creating output.
See [engine decisions](decisions.md#runtime-and-engine) for the updated comparison.

## Local artifacts

From this worktree:

- `dist/phase-1-darwin-arm64/potty/`: complete normal plugin folder.
- `dist/phase-1-darwin-arm64/INSTALL.md`: installation and cleanup notes.
- `dist/phase-1-darwin-arm64/SHA256SUMS`: checksums of regular plugin files.
- `dist/potty-phase-1-darwin-arm64.tar.gz` and its `.sha256` file: archive and checksum.
- `dist/package-smoke-report.json`: relocated headless verification results.
- `.potty-dev/run-jGsLC9/reports/`: fresh core testbench JSON/JUnit/output reports.

These files are ignored, machine-local artifacts, not committed release assets.
A new clone must rebuild them. The private package uses prototype version `0.0.0`.
The native stack has been exercised only on macOS arm64 with Obsidian 1.15.0;
this new package still needs live installation acceptance.

### Packaging input and verification

The local handoff uses the portable bundle already deployed to the approved
synthetic vault `run-ZcDVaY`, not personal configuration. Before use, the fixture's
canonical path and `.potty-fixture.json` identity were checked. The Node binary
SHA-256 is `533bd644c5ae0e0ea3a80e433aad16b817447ccba1e1eea701875eac80cb75d4`;
its complete LICENSE SHA-256 is
`8e603aa87c70d36e497004f0dec63111511cb61b7d65ace12e10ea791599286c`.
Both match [the recorded official-runtime provenance](portable-runtime.md).
Native dependency versions match `pnpm-lock.yaml`.
The plugin source files are copied from this worktree, not the older deployed source.

A fresh `pnpm deploy --prod --offline` attempt failed because the local pnpm
metadata cache lacks `@lydell/node-pty-win32-arm64`. No supply-chain policy was
disabled and no dependency version changed. Reusing the existing trusted bundle
avoids claiming that the dependency export was rebuilt from the local store.

Relocated verification copied the complete plugin to a new synthetic vault with
spaces in its plugin path. It ran the packaged host adapter, manager, worker,
real PTY, and engine with the bundled official Node and synthetic shell state.
It passed Unicode shell output, PTY/snapshot resize to 23 rows by 91 columns,
reattachment to the same shell PID and variable, full-snapshot delivery, and
manager/shell cleanup. No Obsidian API or UI was used.

The macOS verification policy denied network access except Unix sockets and
blocked Nix-store reads. Explicit Nix-read and TCP-loopback attempts returned
`EPERM`; the local manager socket remained usable. The original probe policy's
blanket network denial also blocks Unix sockets, so it cannot run this manager.
This policy does **not** confine access to personal files. See [testing safety](testing-safety.md).
The report's single-run open/reattach times are smoke-test observations, not a
performance benchmark or acceptance result.

## Test the already approved vault

Use only this existing synthetic vault for the local UI test:

```text
/Users/fran/Documents/Projects/github.com/frangonf/potty/.potty-dev/run-ZcDVaY/vault
```

Its marker must contain `schemaVersion: 1` and `runId: "run-ZcDVaY"`.
Do not substitute the active vault or your real notes.
The installed normal plugin is `potty`; the guarded one is `potty-diagnostic`.
No update is needed just to test their previously deployed runtime behavior.
The command palette label follows the installed manifest name:
**Open Potty terminal** under **Potty** or **Potty Terminal**, not Potty Diagnostic.

To test the new package specifically:

1. In the verified test vault, end any disposable shell work and disable only the
   normal Potty plugin. Unload ends its shells; pane closure alone does not.
2. Back up its existing `potty/` folder outside `.obsidian/plugins/`. Keep the old
   settings if needed; the package contains no personal `data.json`.
3. Verify the package, then copy the **entire** packaged `potty/` folder into that
   test vault's `.obsidian/plugins/`. Preserve symlinks and executable permissions.
   Do not merge over an enabled plugin or copy only `main.js`.
4. Enable **Potty Terminal** in that vault. Before opening a terminal, select
   **Clean environment** for the first pass. Opening in the default **User shell**
   loads your normal startup files and can save history.
5. Do not restart the whole app. Do not modify real-vault plugins or CLI registration.

Verify the package from its output folder:

```sh
cd dist/phase-1-darwin-arm64
shasum -a 256 -c SHA256SUMS
```

If transferring the tarball, verify its adjacent checksum before extraction:

```sh
cd dist
shasum -a 256 -c potty-phase-1-darwin-arm64.tar.gz.sha256
# Extract into a new directory, not over an installed plugin.
mkdir extracted-phase-1
tar -xzf potty-phase-1-darwin-arm64.tar.gz -C extracted-phase-1
```

### User acceptance checklist

Record pass/fail, OS/app version, shell mode, and a screenshot or exact error.
These checks remain pending unless the deployment history explicitly records otherwise.
Do not send shell environment dumps, startup files, or secrets as test evidence.

- [ ] Open the normal terminal. Confirm the status line shows the expected shell
      mode and executable. Click the pane and physically type a short command.
      Check Enter, Backspace, arrows, Tab, and Ctrl+C during `sleep 10`.
- [ ] Type `printf '\033[1;32mPotty café 界\033[0m\n'`.
      Check bold green text, Unicode width, cursor placement, wrapping, and clipping.
- [ ] Try **Font family → Automatic** and an installed monospace font.
      Confirm the open pane changes immediately. Nerd Font icons need an installed
      Nerd Font; no font is bundled or downloaded.
- [ ] Drag the pane boundary. Run `stty size` before and after. Confirm dimensions
      follow the visible pane without clipped or stale screen content.
- [ ] In a disposable session, run `echo $$; export POTTY_PHASE1=still-here`.
      Close only the pane, then reopen **Open Potty terminal**. Run
      `echo $$; echo "$POTTY_PHASE1"`. Expect the same PID and `still-here`, with
      the prior screen restored. This does not test app-restart persistence.
- [ ] Switch **Shell environment** to the other mode while attached. Confirm the
      current shell is unchanged. Run `exit`, then reopen; expect the new mode.
      In user mode, check your expected prompt/aliases/PATH yourself; agents must not
      inspect your startup files. Clean mode uses fixed Bash and synthetic HOME.
- [ ] In user mode, check `printf '%s\n' "$TERM_PROGRAM"` gives `potty` and
      `printf '%s\n' "$TERM"` gives `xterm-256color`. Check `locale` is UTF-8.
- [ ] For a new user-mode session, an invalid executable override such as
      `/no-such-potty-shell` must show an error without silently starting another shell.
      Clear the override afterwards. Reattachment intentionally keeps an existing shell.
- [ ] Potty Diagnostic remains clean Bash; its shell mode and override are disabled.
- [ ] End test shells with `exit`. Disabling only the normal plugin should stop
      its manager and owned sessions, not Obsidian or the diagnostic's processes.

If startup fails, report the visible error. Do not delete sockets or state folders
blindly, use broad process-name kills, or fall back to another vault.
Normal state is under `$XDG_STATE_HOME/potty` or `~/.local/state/potty`, outside the
vault. Do not delete it while a manager is running. Removing the test plugin after
unload does not automatically delete that state or user-shell history.

## Remaining Phase 1 gates

| Planned work / exit check                       | Current evidence                                                                                   | Remaining work                                                                                                                           |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Investigate reported reference-plugin hang      | Not reproduced or profiled; not a blocker to prototype work                                        | Record a reproduction/profile only if the original environment is available; no reference code copied                                    |
| Target host launches a local shell              | November 6 host/interactive evidence; November 12 deployment; relocated headless package passes    | Physical keyboard/visual acceptance and live smoke of the newly packaged installation                                                    |
| Disconnect/reattach while sidecar stays running | Real-PTY headless tests preserve PID, variable, and full screen                                    | User acceptance of pane close/reopen in the current Obsidian adapter                                                                     |
| Manual offline installation                     | Complete private package, bundled official runtime/native dependencies, file and archive checksums | Install it in Obsidian; clean-machine/offline/quarantine verification remains separate release work                                      |
| PTY/engine behavior and unsupported APIs        | Bytes, Unicode/styling, resize, bounded output, validation and cleanup tested                      | No mode-aware input, terminal replies, mouse reporting, paste, selection/copy, or scrollback acceptance; no full-screen/agent acceptance |
| Workspace and versioned local boundary          | Source scaffold, protocol v3, manager, browser-compatible client, tested shared packaging layout   | Production TypeScript implementation and automated import-boundary enforcement remain open                                               |
| Event-loop / worker evaluation                  | Current child-process layout; bounded-output correctness tests                                     | No comparative workload measurements or numeric latency/CPU/memory budgets; PRD step 7 remains open                                      |

App-wide restart/crash tests still require an approved isolated guest or test machine.
App-restart persistence is not implemented; it is not a hidden feature of reconnect.
No Neovim tests were run or added. Broader compatibility belongs to the next milestone.
Do not mark Phase 1 complete based solely on a green headless suite.

## Rebuild and checks

Verification in this worktree passed on macOS arm64 with the Nix-managed Node
26.13.0 and pnpm 12.9.0: `potty:check` (formatting, Nix checks, TypeScript, and
all 96 tests), `devenv test` (tool versions), and `potty:bench` (44 core tests in
fresh synthetic state). The separate packaged-runtime verification also passed.
No live Obsidian acceptance or clean-machine test was run for this package.

Use the pinned Nix environment. Create the output parent first and choose a new
absolute output path. Existing output is never overwritten.

```sh
devenv shell
pnpm install --frozen-lockfile
pnpm package:obsidian /absolute/trusted/portable-bundle /absolute/new-output
```

The input needs `runtime/node`, its complete `runtime/LICENSE`, and production
`node_modules` with both pinned native packages. Obtain it with the verified-runtime
procedure in [portable-runtime.md](portable-runtime.md). The packager validates
layout and symlink containment, **not authenticity or platform compatibility**.
The copied bundle must be trusted and appropriate for the target OS/architecture.

```sh
devenv tasks run potty:check
devenv test
devenv tasks run potty:bench
```

The package tests cover source placement, Obsidian-style entry evaluation,
permissions, preserved dependency links, complete regular-file checksums, missing
inputs, output collisions/overlap, and escaping/excluded symlink targets.
See [decisions](decisions.md) for the retained runtime, engine, lifetime, and distribution limits.
