# Development

This repository contains a workspace scaffold, native probes, and a test-only terminal prototype.
Production TypeScript entry points remain empty.
The [development plugin](obsidian-local-dev.md) provides a diagnostic and a shell pane in a synthetic vault.
Its native smoke check passed inside local Obsidian 1.15.0.
The [session manager](session-prototype.md) has headless detach/reattach tests and was deployed to the approved synthetic vault on 2026-11-12.
Live reconnect acceptance remains open. A [standalone test package](phase-1-testing.md) is ready for manual testing.
Production packaging, app-restart persistence, and full terminal compatibility remain incomplete.
Refer to [the feasibility report](feasibility.md) for test results and limits.

## Toolchain

Use devenv 2.4.0. `devenv.lock` pins nixpkgs and the devenv modules.
`nix/toolchain.nix` selects Node 26 and pnpm 12 from that input.
`pnpm-lock.yaml` separately locks JavaScript dependencies.
The Nix environment also supplies GnuPG for verifying official runtime archives
in the [portable packaging experiment](portable-runtime.md). That experiment uses
an official Node distribution as an explicit packaging input; it does not change
the development Node selection.

The workspace includes tooling, checks, and a short-lived PTY/Ghostty probe.
It deliberately omits release deployment, secrets, service supervision, and hook
installation.

```sh
devenv shell
pnpm install --frozen-lockfile
pnpm check
```

Or run the Nix-managed checks directly:

```sh
devenv tasks run potty:check
devenv test
```

`potty:check` checks formatting, Nix formatting, TypeScript configuration, harness
tests, and native probe tests. `devenv test` checks the configured tool versions.
`pnpm test` runs the harness and probe tests independently. They require Unix and
available native prebuilds; headless checks have passed on macOS arm64 and Linux x64. There are no production TypeScript build,
dev-server, or full-application tests yet. `pnpm package:obsidian` assembles the
prototype JavaScript and trusted portable dependencies; it is not a production build.

For performance runs, see [headless measurements](performance.md).
For the separate `pnpm bench:package` smoke check with an official runtime,
see [relocated package testing](phase-1-testing.md#relocated-package-check).

Use `pnpm bench` or `devenv tasks run potty:bench` for the core native suite with
fresh synthetic vault/HOME/TMP/XDG directories and retained JSON/JUnit reports.
`pnpm bench:prepare` creates an unopened development vault without running tests.
Both write only beneath the ignored `.potty-dev/` directory and accept no target
path or executable argument. See [the testbench guide](testbench.md). They do not
launch Obsidian, invoke its CLI, or load Neovim.

Run `pnpm --filter @potty/sidecar probe` in the development shell to print a native
probe report. It starts a fixed, short-lived `/bin/sh` command, feeds its PTY bytes
to Ghostty, and verifies the resulting snapshot. An optional executable path tests
another Node runtime. Do not point it at the real Obsidian executable.
See [test isolation](testing-safety.md) before any Obsidian or CLI integration test.
A disposable vault alone does not protect the user's application state.
Neovim integration is out of scope for this testbench.

For deliberate dependency changes, enter the shell, change the manifests, run
`pnpm install`, and review `pnpm-lock.yaml`.
Use `devenv update` only for an intentional environment update.

## Layout

- `packages/protocol`: private package with prototype framing and validation helpers.
- `packages/sidecar`: Unix session manager, PTY/engine child worker, and native probes.
- `packages/client-core`: browser-compatible canvas renderer and basic keyboard input.
- `apps/obsidian`: prototype view and plugin-owned manager/socket adapter.
  The guarded development plugin loader lives under `testbench/obsidian`.
- `apps/web`: reserved directory; not an application or workspace package yet.
- `testbench`: Node-only fixture generator, headless suite runner, and harness tests.
- `.potty-dev`: ignored run artifacts; never a source of production configuration.
- `nix`: development tool selection and tasks.
- `specs/PRD.md`: the product plan and references.

TypeScript source entry points are empty modules. The executable `.mjs` and `.cjs`
prototype and probes are separate and covered by behavioral tests, not TypeScript checks.
Internal packages use `workspace:*` links.
Keep the protocol independent of both implementations. Keep Node and Obsidian APIs
out of client-core. Automated import-boundary enforcement is future work.

The [shell selection policy](shell-policy.md) defines the account default, explicit override, and clean test mode.
The guarded development worker explicitly selects clean Bash.
The normal prototype plugin has settings for user shell (default), clean environment,
an executable override, and font family. User mode loads normal startup files;
automated tests use synthetic configuration. See [local deployment history](obsidian-local-dev.md#shell-profiles-deployment-2026-11-12).

The sidecar pins native PTY and Ghostty dependencies and uses their prebuilds.
Keep optional dependencies enabled for the PTY platform package. The Ghostty
install script is explicitly denied; native compilation is not part of setup.
`pnpm package:obsidian <trusted-portable-bundle> <absolute-new-output-dir> [version]`
creates a standalone `potty/` folder, installation notes, and plugin-file SHA-256 checksums.
The output parent must exist. It refuses existing output, overlapping paths, missing
inputs, and escaping symlinks. The bundle is a trusted maintainer input; the command
does not verify its provenance or download dependencies. See [test packaging and acceptance](phase-1-testing.md).

Zig, Rust, public release packaging, and CI remain future work. Development Nix packages
are not portable release artifacts.
