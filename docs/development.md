# Development

This repository contains a workspace scaffold. It has no PTY, terminal engine,
renderer, runnable Obsidian plugin, or behavioral tests yet.

## Toolchain

Use devenv 2.4.0. `devenv.lock` pins nixpkgs and the devenv modules.
`nix/toolchain.nix` selects Node 26 and pnpm 12 from that input.
`pnpm-lock.yaml` separately locks JavaScript dependencies.

The scaffold includes only workspace tooling and checks. It deliberately omits
deployment, secrets, service supervision, and hook installation.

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

`potty:check` checks formatting, Nix formatting, and TypeScript configuration.
`devenv test` checks the configured tool versions. Neither tests terminal behavior.
There are no build, dev-server, or application-test commands yet.

For deliberate dependency changes, enter the shell, change the manifests, run
`pnpm install`, and review `pnpm-lock.yaml`.
Use `devenv update` only for an intentional environment update.

## Layout

- `packages/protocol`: private package reserved for the wire contract.
- `packages/sidecar`: private Node-side package reserved for PTYs and the engine.
- `packages/client-core`: private browser-compatible package reserved for rendering.
- `apps/obsidian`: private host adapter package. No installable plugin exists yet.
- `apps/web`: reserved directory; not an application or workspace package yet.
- `nix`: development tool selection and tasks.
- `specs/PRD.md`: the product plan and references.

Source entry points are empty modules. Internal packages use `workspace:*` links.
Keep the protocol independent of both implementations. Keep Node and Obsidian APIs
out of client-core. Automated import-boundary enforcement is future work.

Native dependencies, Zig, Rust, release packaging, and CI belong to the feasibility
work described in the PRD. Development Nix packages are not portable release artifacts.
