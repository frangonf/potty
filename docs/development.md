# Development

This repository contains a workspace scaffold and headless native feasibility
probes. Application entry points remain empty. There is no production sidecar,
session manager, renderer, or runnable Obsidian plugin yet.
See [the feasibility report](feasibility.md) for tested behavior and blockers.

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

`potty:check` checks formatting, Nix formatting, TypeScript configuration, and the
native probe tests. `devenv test` checks the configured tool versions.
`pnpm test` runs the probe tests independently. They require Unix and available
native prebuilds; only macOS arm64 has been tested. There are no build, dev-server,
or full-application tests yet.

Run `pnpm --filter @potty/sidecar probe` in the development shell to print a native
probe report. It starts a fixed, short-lived `/bin/sh` command, feeds its PTY bytes
to Ghostty, and verifies the resulting snapshot. An optional executable path tests
another runtime. Read the feasibility report before pointing it at Obsidian.

For deliberate dependency changes, enter the shell, change the manifests, run
`pnpm install`, and review `pnpm-lock.yaml`.
Use `devenv update` only for an intentional environment update.

## Layout

- `packages/protocol`: private package reserved for the wire contract.
- `packages/sidecar`: private Node-side package; `probes/` tests PTY and engine feasibility.
- `packages/client-core`: private browser-compatible package reserved for rendering.
- `apps/obsidian`: private host adapter package. No installable plugin exists yet.
- `apps/web`: reserved directory; not an application or workspace package yet.
- `nix`: development tool selection and tasks.
- `specs/PRD.md`: the product plan and references.

Application source entry points are empty modules. The executable `.mjs` probes
are separate from them and covered by behavioral tests, not TypeScript checks.
Internal packages use `workspace:*` links.
Keep the protocol independent of both implementations. Keep Node and Obsidian APIs
out of client-core. Automated import-boundary enforcement is future work.

The sidecar pins native PTY and Ghostty dependencies and uses their prebuilds.
Keep optional dependencies enabled for the PTY platform package. The Ghostty
install script is explicitly denied; native compilation is not part of setup.
Zig, Rust, release packaging, and CI remain future work. Development Nix packages
are not portable release artifacts.
