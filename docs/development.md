# Development

Use the [testing guide](testing.md) to choose checks for a change and record
results. The [platform guide](platform.md) covers packaging and client handoff.
For historical evidence, see the [original plugin candidate](history/1.0-acceptance.md),
[Obsidian diagnostic](history/obsidian-local-dev.md) and [feasibility results](history/feasibility.md).

## Toolchain

Use devenv 2.5.0. From the repository root, select the CLI for this shell
with the same command the monthly update workflow uses to build it.

```sh
export PATH="$(nix-build --no-out-link nix/update.nix -A devenv)/bin:$PATH"
devenv version
```

`devenv.lock` pins one `nixos-unstable-small` snapshot for the CLI and
development tools. The devenv modules have their own matching release tag.
`nix/toolchain.nix` selects Node 26 (minimum 26.15.1) and pnpm 12 from that input.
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
tests, and PTY and engine probe tests. `devenv test` checks the configured tool versions.
`devenv tasks run potty:policy` lints and audits the GitHub workflows with
actionlint and zizmor, then scans the full git history with gitleaks. CI runs the
same script. `pnpm check:licenses` fails on a dependency license that has not been
reviewed in `packaging/licenses.mjs`.

Dependabot groups weekly npm and Actions updates. Patch and minor updates merge
on their own after both checks pass. Terminal engine packages, major versions and
minor bumps below 1.0 wait for review. Dependabot cannot read `devenv.lock`, so
the monthly `nix-update.yml` workflow opens that pull request, which always needs
review. NetBird, the Alpine image and the source pins are updated by hand.
See the [update policy](update-policy.md) for full cadence, security-response
and rollback rules.

`pnpm test` runs the harness and probe tests independently. They require Unix and
available native prebuilds. The current platform tests ran on Linux x64.
Project checks also run `pnpm bench:clients` on each PR, including dependency
updates. To repeat locally on macOS arm64 or Linux x64 after the locked install,
set `CHROME` to a compatible Chromium executable or install the headless shell
with `pnpm exec playwright-core install --only-shell chromium`.

The client suite downloads the official Node archive or accepts a local
`POTTY_NODE_ARCHIVE` tarball. Both paths check the archive hash before extraction.
Update the pins in `testbench/clients.sh` with [the signed runtime checksums](portable-runtime.md#current-runtime-input)
when changing Node. The suite deploys the sidecar from the pnpm store, tests
the relocated plugin with a simulated Obsidian host and real PTYs, then runs
the workspace, SDK and offline replay in isolated Chromium. The clipboard test
uses memory only. Repeat physical input, IME, accessibility and installed-plugin
checks separately in an approved test environment.

CI runs the Linux WebKit window under Xvfb. A real display and clean-machine
installation still need separate testing.
See [platform packaging](platform.md#build-and-check) for the commands.

For performance runs, see [headless measurements](performance.md).
For the separate `pnpm bench:package` smoke check with an official runtime,
see the [relocated package check](#relocated-package-check).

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
If the locked CLI version changes, update both `require_version` and the
module tag in `devenv.yaml`. Select the new CLI with the command above,
run `devenv update devenv`, then repeat the checks with the new lock.

## Relocated package check

Run this separate maintainer check with a trusted, platform-matched portable
bundle from [portable runtime preparation](portable-runtime.md). It executes
that runtime and its native code. It accepts no destination or vault argument.

```sh
pnpm bench:package /absolute/trusted/portable-bundle
```

[Earlier results](history/phase-1-testing.md#relocated-package-check) cover
Linux x64 and macOS arm64.

## Optional tools

After the locked install in the development shell, enable the pinned Rust
toolchain for the [Ratatui example](../examples/ratatui/README.md) and
[job dashboard](../apps/tui/README.md).

```sh
export PATH="$(nix-build --no-out-link nix/ratatui.nix)/bin:$PATH"
pnpm build:preview
pnpm preview
```

Open the loopback address and choose **Replay scenario**. The first build
fetches the crates in the example's Cargo lockfile. The dashboard has its
own lockfile. The regular JavaScript build needs neither Rust nor Docker.

For the [Iroh guest demo](../examples/iroh/README.md), use the separate
WASM target and matching wasm-bindgen CLI. The local relay runs until you
stop the demo with Ctrl+C.

```sh
export PATH="$(nix-build --no-out-link nix/iroh.nix)/bin:$PATH"
pnpm demo:iroh
```

For the [branch preview](../examples/branch/README.md), build its ARM64
guest image first. Nix downloads the ARM64 packages and compiles nothing.

```sh
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
pnpm demo:branch
```

The [optional verifier](../services/verifier/README.md#local-checks) has
a separate pnpm workspace and lockfile. Run its install and typecheck
inside `services/verifier`. The [local checks](testing.md#optional-integrations)
need no Cloudflare account. No build command deploys services.

## Layout

- `packages/protocol` defines [framing and `wire.VERSION`](../packages/protocol/src/wire.ts), validation and screen comparison.
- `packages/sidecar` runs the Unix session manager, PTY workers, the
  [graphics decoder](terminal-graphics.md) shared with the guest and probes.
- `packages/client-core` renders the browser canvas and encodes [terminal input and display metrics](terminal-input.md).
- `packages/session` owns the session SDK, guest worker and scenario runner.
- `packages/react` supplies terminal views. `apps/workspace` contains the
  React workspace and a separate comparison page.
- `packages/network`, `packages/netbird` and `packages/unkernel-netbird`
  supply optional guest connections.
- `apps/tui` reads CLI results. `examples/ratatui` contains Dispatch.
- `services/` contains independent static hosting, storage and verifier configurations.
- `apps/obsidian` provides workspace views, commands, settings and local transport.
  The guarded development plugin loader lives under `testbench/obsidian`.
- `apps/cli` handles project commands, terminal input and replay.
- `apps/web` contains the loopback gateway, web client and custom element.
- `apps/desktop` provides the Linux GTK 3 window and WebKitGTK launcher.
- `packaging` assembles portable builds, previews and the browser SDK.
- `testbench` contains synthetic fixtures, harness tests and browser checks.
- `.potty-dev` holds ignored test artifacts. Keep production configuration separate.
- `nix` defines the development tools and tasks.
- `specs/PRD.md` preserves the original product plan. See the [roadmap](../ROADMAP.md) for current scope.

## Develop runnable reviews

Start with `pnpm demo:review` on Linux x64. The
[workspace guide](../apps/review/README.md) covers the Node, FastAPI,
Vite and multi-service examples, local builds and deployment options.
Use `pnpm demo:graphics:all` separately for [graphical Linux](../examples/graphics).

- `apps/review` owns the UI. Use the [public subpaths](review-sdk.md)
  when wiring it to `packages/session`, `packages/react` and `packages/network`.
- `packages/protocol` validates the [artifact](review-artifact.md).
  `services/reviews` handles trusted delivery and `services/review-gateway`
  handles separately approved connections.
- `examples/review-ci` holds the inactive [GitHub templates](review-ci.md).
  `examples/sdk-environment`, `examples/sdk-react-preview` and
  `examples/sdk-graphics` exercise standalone consumers.

Run [the relevant lanes](testing.md#runnable-reviews) after changing an
entry point. Keep app-specific routing and product state out of the SDK.

## TypeScript and runtime builds

TypeScript 7 provides `tsc` for workspace checks and SDK contract tests.
The packaging scripts import the `typescript6` alias for the compiler API
they use to rewrite imports, extract protocol types and emit declarations.
Keep that alias on 6.x until those scripts support the native compiler API.
Neither compiler ships with Potty.

Edit runtime code in each app or package's `src/` directory. Use `.ts` for
modules and `.tsx` for components with JSX. Use explicit `.ts` extensions for
relative imports of source modules. The SDK build generates `.d.mts` files for the ES modules that consumers
receive. Annotate exported functions and types in the implementation.
The declaration build reports signatures that need an explicit type. Keep Node and Obsidian imports out of
the browser client and the protocol.

`pnpm build:runtime` uses esbuild to mirror the runtime under `dist/runtime/`.
The build maps source imports to the shipped paths. For example,
`packages/sidecar/src/manager.ts` becomes
`dist/runtime/packages/sidecar/manager.mjs`. The plugin and the helpers
loaded through `require()` use CommonJS. Declare a default export for those
files and check the format selection in `packaging/emit.mjs`. Worker URLs
and runtime file lookups still use the shipped JavaScript filenames.

The root test, bench and packaging commands run the build for you. Rebuild
before running generated files or packaging scripts directly. Local links
in the runtime tree provide access to pnpm dependencies and the optional
desktop binary. Portable packages use explicit file lists. Packaging tools
and Obsidian layout and package scripts stay in JavaScript.

`pnpm build:sdk` also assembles the browser libraries and generates shared
declarations. Workspace exports point to TypeScript. Run this build before
`pnpm pack` so the JavaScript files under `dist/` match the
`publishConfig.exports` entries. `pnpm typecheck` builds the SDK before
checking the packages, apps and TypeScript tests. The compiler checks types
without emitting JavaScript.

The [shell selection policy](shell-policy.md) defines the account default, explicit override, and clean test mode.
The guarded development worker explicitly selects clean Bash.
The normal prototype plugin has settings for user shell (default), clean environment,
an executable override, and font family. User mode loads normal startup files;
automated tests use synthetic configuration. See [local deployment history](history/obsidian-local-dev.md#shell-profiles-deployment-2026-11-12).

The sidecar pins native PTY and Ghostty dependencies and uses their prebuilds.
Keep optional dependencies enabled for the PTY platform package. The Ghostty
install script is explicitly denied; native compilation is not part of setup.
`pnpm package:obsidian <trusted-portable-bundle> <absolute-new-output-dir> [version]`
creates a standalone `potty/` folder, installation notes, and plugin-file SHA-256 checksums.
The output parent must exist. It refuses existing output, overlapping paths, missing
inputs, and escaping symlinks. The bundle is a trusted maintainer input; the command
does not verify its provenance or download dependencies. See [candidate packaging and acceptance](history/1.0-acceptance.md).

Public distribution remains future work. Development Nix packages
are not portable release artifacts.
