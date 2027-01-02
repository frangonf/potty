# Sidecar feasibility

> Historical evidence. Read [decisions](../decisions.md) for the current engine, [session limits](../session-limits.md) for current bounds and the [platform guide](../platform.md) for current packaging and open checks.

## Status: host launch passed; session manager passed headless tests

The native and first interactive results below are from 2026-11-06.
The current source also has a [session manager](session-prototype.md), tested without Obsidian on 2026-11-12.
The manager was deployed to the approved synthetic vault later that day.
Deployment is not live reconnect acceptance. A [standalone test package](phase-1-testing.md) now passes relocated headless checks.
Phase 1 of [the PRD](../../specs/PRD.md#6-plan) remains incomplete.

The native dependencies work together under the development Node runtime on the
tested machine. The installed Obsidian build disables Electron's `RunAsNode` fuse.
Its executable cannot use the proposed `ELECTRON_RUN_AS_NODE=1` launch path.
Do not change the installed application's fuses or weaken its signing protections.

Follow-up: the [portable runtime experiment](../portable-runtime.md) passed the same
probe and all nine tests with an official Node binary packaged alongside the native
dependencies, with network access and Nix-store reads denied. This is the candidate
used by the passing host diagnostic below. Session persistence remains unverified. The original development-runtime results below are retained.

## Follow-up: real Obsidian diagnostic passed

The guarded development plugin passed its native smoke check inside Obsidian 1.15.0
on 2026-11-06 at 22:09 UTC, in the explicitly approved local synthetic vault.
It launched the packaged official Node 26.13.0 runtime from Electron 43.8.4 and
verified PTY bytes and the expected styled Ghostty snapshot. See the
[host-test evidence and exact local workflow](obsidian-local-dev.md).
The disabled RunAsNode path remains unused. A follow-up test-only pane now connects
a canvas renderer to a real Bash PTY/Ghostty sidecar through private pipes. Automated
checks cover input, Unicode, resize, interrupt, wrong-vault rejection, and ordinary
job cleanup. See the local-development guide for live acceptance status. Persistence,
mode-aware terminal compatibility, and restart tests remain pending. Earlier unverified-host
statements below describe the original headless experiments.

## Target and dependencies

| Component                         | Tested value                                                   |
| --------------------------------- | -------------------------------------------------------------- |
| OS                                | macOS 27.0.1, build 26A434; Darwin 27.0.0                      |
| Architecture                      | arm64                                                          |
| Obsidian bundle version           | 1.15.0, installed at `/Volumes/Apps/Obsidian.app`              |
| Electron framework bundle version | 43.8.4, read from its Info.plist                               |
| Development Node                  | 26.13.0 from devenv/Nix; module ABI 147, Node-API 10           |
| pnpm                              | 12.9.0 from devenv/Nix                                         |
| PTY                               | `@lydell/node-pty` and its darwin-arm64 package, 1.2.0-beta.18 |
| Engine binding                    | `@coder/libghostty-vt-node` 0.1.0-beta.7; native Node-API 10   |
| Ghostty build metadata            | `0.1.0-dev+83fb95624b0439ee660c2679b43b38c8b63769cd`           |
| Probe terminal                    | 40 columns, 6 rows, no scrollback                              |

Package versions and archive integrity are pinned in `pnpm-lock.yaml`. The
Ghostty install script only prints build instructions and is explicitly denied
in `pnpm-workspace.yaml`. No native builds or dependency install scripts were
needed. Keep optional dependencies enabled: the PTY wrapper needs its platform
package, including `pty.node` and `spawn-helper`.

## Results

| Check                                               | Expected                                                      | Observed                                                                                              |
| --------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Native modules under development Node               | Both load without compilation                                 | Pass                                                                                                  |
| Short-lived `/bin/sh` on a PTY                      | Exit 0 and provide byte output                                | Pass: 26 bytes as Buffers with `encoding: null`                                                       |
| PTY output fed into Ghostty                         | First snapshot row is `Potty café 界`, with a bold first cell | Pass; full cell snapshot returned                                                                     |
| Main Obsidian executable in Node mode               | Execute the probe and return JSON                             | Fail: exited 0 with `Opened .../probes/native.mjs`, not a probe report                                |
| Obsidian helper in Node mode                        | Execute the same probe                                        | Fail: `Unable to find helper app`; no JSON report                                                     |
| Electron fuse inspection                            | Determine whether Node mode is allowed                        | `RunAsNode is Disabled`, read with `@electron/fuses` 2.1.2                                            |
| Relocated native dependency package                 | Run without workspace links, network access, or installation  | Pass under development Node; all 9 symlinks stayed inside the extracted package                       |
| Obsidian-native ABI compatibility                   | Load both modules using Obsidian's runtime                    | Blocked by the launch path; not established                                                           |
| Client disconnect, Obsidian quit/restart, reconnect | Keep a live shell and reattach                                | Not tested in the original probe; current headless reconnect tests pass. App restart remains untested |

The main-executable experiment was treated as an open-file request by the running
application. This was not a zero-contact test. Future application launches require the
[isolated environment](../testing-safety.md), even when the fuse is enabled. No plugin
was installed, no fuse was changed, and the existing Obsidian process was not
stopped. Startup from inside the Obsidian renderer remains untested.

The offline experiment packaged the sidecar workspace's dependencies with
`pnpm deploy`, archived and extracted the result in a separate temporary directory,
and ran `probes/native.mjs` with an empty environment except for
`PATH=/usr/bin:/bin`. macOS `sandbox-exec` denied network access. It still used the
absolute path to the development Node binary in the Nix store. This proves that
the native files can travel together on this machine, **not** that a release can
run without an installed Node runtime, on a clean machine, or on another platform.

The first `deploy --offline` attempt lacked cached metadata for other platforms'
optional PTY packages. A normal online deploy populated that metadata; a subsequent
non-legacy offline deploy passed without bypassing supply-chain checks. Preparing
a package may need network access. Running the extracted probe did not.

## Repeat the probes

Enter the development shell and install the locked dependencies:

```sh
devenv shell
pnpm install --frozen-lockfile
pnpm test
pnpm --filter @potty/sidecar probe
```

The last command prints JSON and exits 0 only if the selected runtime successfully
runs the native check. Without an argument it uses the development Node runtime.
To select a different executable, pass its full path as the only argument:

```sh
pnpm --filter @potty/sidecar probe /absolute/path/to/node
```

The runner sets `ELECTRON_RUN_AS_NODE=1`, clears `NODE_OPTIONS` and `NODE_PATH`,
limits captured output to 1 MiB, and kills its child at a 15-second deadline.
It does not silently fall back to another runtime. The native check has a
5-second PTY deadline and disposes its terminal. It runs a fixed `/bin/sh -c`
command with a minimal environment; it does not source the user's interactive
shell configuration. Reports contain runtime paths and fixed probe output, not
user terminal history.

Only inside the approved isolated test environment, inspect the test application's
fuse first. This command is read-only but downloads the inspection tool on first use:

```sh
pnpm dlx @electron/fuses@2.1.2 read --app /absolute/path/to/Obsidian.app
```

If `RunAsNode` is enabled in the isolated test installation, its main and helper
executables can be evaluated there. Do not use the real installed application:
the runner can start an application or forward an open-file request if it ignores
Node mode. A command-line launch alone does not prove that an Obsidian renderer
can launch and retain the same child process. See [test isolation](../testing-safety.md).

### Relocated offline probe package

Run these commands inside `devenv shell`, from the repository root. The package
is for the current OS and architecture. This is an experiment, not a release
artifact or an installable plugin.

```sh
work=$(mktemp -d /tmp/potty-offline.XXXXXX)
runtime=$(command -v node)
pnpm --filter @potty/sidecar deploy --prod "$work/package"
tar -czf "$work/probe.tar.gz" -C "$work/package" .
shasum -a 256 "$work/probe.tar.gz"
mkdir "$work/extracted"
tar -xzf "$work/probe.tar.gz" -C "$work/extracted"
(cd "$work/extracted" && env -i PATH=/usr/bin:/bin \
  "$runtime" probes/native.mjs)
```

On the tested macOS host, enforce the no-network check with:

```sh
(cd "$work/extracted" && env -i PATH=/usr/bin:/bin \
  /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' \
  "$runtime" probes/native.mjs)
```

Retain the JSON result and checksum with any package used for further testing.
The shell used for the check must exit, and no probe-owned process should remain.
Keep dependency license files in the package. The follow-up report tests a portable
runtime candidate. License review, release checksums, signing, and clean-machine
installation are still required before distribution.

## Automated coverage and limits

The [core testbench](../testbench.md) now adds fixture/path/environment checks,
split UTF-8 and alternate-screen checks, and a real shell input/resize round trip.
Run `pnpm bench` for fresh synthetic state and retained reports. The original
runtime and packaging observations above remain historical results.

`pnpm test` uses Node's built-in test runner. It covers real native loading,
PTY bytes, known Unicode/styled snapshot output, dependency-load errors, runtime
selection, non-JSON output, missing executables, nonzero exits, timeout handling,
and CLI exit status. The tests require Unix and native prebuilds for the host;
macOS arm64 and Linux x64 have headless coverage. They do not launch Obsidian.

The probes use `.mjs` so the chosen runtime can execute them without a TypeScript
loader or build step. Workspace TypeScript checks do not type-check these scripts.

The binding's published `dist/types.d.ts` exposes feed, resize, snapshots, mouse
encoding, and disposal. It does not expose a keyboard encoder or a terminal-reply
callback. This is an API inventory, not an application compatibility test. Basic shell input and PTY/engine resize now have headless checks. Mode-aware
keyboard encoding, paste, terminal replies, mouse behavior, scrollback, `tmux`,
coding agents, and sustained-output performance remain untested. Neovim integration
is out of scope for the current testbench.

## Current decision (2026-11-12)

Keep the official bundled Node runtime and the exact native dependency versions.
The first host launch passed. Do not repeat the disabled `RunAsNode` experiment.
The current source adds session listing, attach/detach, reconnect, and bounded socket output.
Headless tests verify these functions. They do not establish live Obsidian acceptance.

Finish the approved keyboard, visual, resize, and pane-closure checks.
Use the required approval and isolation for live persistent-session tests.
Measure responsiveness, memory, and sustained-output behavior before production decisions.

December 12 update. Mode-aware input and replies now block compatibility.
Compare official WASM 1.1.0 in the sidecar while keeping the existing native baseline.
Refer to the [engine release policy](session-prototype.md#engine-release-policy).

## Original next decision (before the host test)

The text below records the earlier decision. The host test has since passed.

Use the separately packaged official Node binary from the follow-up experiment
as the candidate for an Obsidian host-launch test. Native-module loading passed
outside Obsidian. Actual host startup and session survival still require evidence;
a process owned by Obsidian must not be assumed to survive Obsidian quit.
Do not ship the Nix development runtime as a portable artifact.

Once a path works, add the private local transport and a live-session probe. Test
client disconnect and reconnect first, then actual Obsidian quit and restart in
the isolated guest with a synthetic test vault, never the user's running app.
Verify socket permissions, cleanup, and that reattachment
receives a current full snapshot. Do not claim Phase 1 complete before these checks
and the engine API gap investigation pass.

## Sources checked

- [Electron fuse documentation](https://github.com/electron/electron/blob/main/docs/tutorial/fuses.md)
- [Electron fuse inspection CLI](https://github.com/electron/fuses)
- [Ghostty Node binding](https://github.com/coder/libghostty-vt-node), plus the installed beta.7 declarations
- [PTY package](https://github.com/lydell/node-pty), plus the installed beta.18 loader
- `pnpm deploy --help` from the Nix-managed pnpm 12.9.0
