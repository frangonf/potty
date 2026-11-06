# Agent instructions

Read `specs/PRD.md` for the product plan and `docs/development.md` for the current setup.
This repository is a scaffold with headless feasibility probes. Do not describe empty
application entry points as implemented terminal features. See `docs/feasibility.md`
for measured results and current blockers.

## Boundaries

- `packages/protocol`: host-independent wire types and helpers.
- `packages/sidecar`: Node runtime, PTY, and engine integration.
- `packages/client-core`: browser-compatible rendering and input; no Node or Obsidian APIs.
- `apps/obsidian`: Obsidian-specific host adapter.
- `apps/web`: reserved for a future browser client.

Use devenv/Nix as the toolchain authority and pnpm workspaces for JavaScript dependencies.
Keep packages private until publication and licensing have been decided.
The current checks are `devenv tasks run potty:check` and `devenv test`.
The first includes native probe tests (`pnpm test`); the second checks tool versions.
Probe tests cover a short-lived PTY and snapshot, not a functional terminal product.
They have been exercised on macOS arm64 only. Add meaningful tests before implementing
new runtime behavior.

Use the cloned Obsidian Ghostty plugin as a behavioral reference only. Do not copy its code,
fork it, or submit upstream pull requests as part of this project. Review ownership and
license obligations before copying code from `frangonf/shitty`.
