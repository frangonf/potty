# Agent instructions

Read `specs/PRD.md` for the product plan and `docs/development.md` for the current setup.
The private test candidate includes standalone clients, browser guests and an
Obsidian adapter. Do not describe the prototype as a finished terminal product.
`docs/README.md` indexes the documentation. See `docs/testing.md` for acceptance checks and `docs/history/feasibility.md`
for earlier measurements.

## Protect the real setup

The user has explicitly approved local Obsidian diagnostic testing in the generated
synthetic vault, without a VM for now, and the first interactive terminal prototype.
This includes registering/opening that exact vault, loading its guarded development
plugin, scoped plugin reloads, and testing pane input/resize/closure. Verify the canonical path and
fixture identity; never fall back to the active vault. Real notes and personal
configuration remain out of scope. App-wide restart/crash tests remain deferred.
This authorization supersedes the earlier guest-only diagnostic guidance.
On 2026-11-12 the user also approved a normal `potty` plugin in that synthetic vault.
Its user mode loads the user's real account shell and startup files when the user opens it,
and it creates `~/.local/state/potty/` (or under `$XDG_STATE_HOME`). Agents must not read or copy those
startup files, and automated tests still use synthetic configuration only.

The repo-local core testbench is approved; Neovim is out of scope. Use `pnpm bench`
for fresh synthetic state and reports, or `pnpm bench:prepare` to create an unopened
vault. See `docs/testbench.md`. Neither command launches or registers Obsidian.
Keep real notes, app/profile state, CLI registration, and personal editor config
out of bounds. Do not inspect or copy them for fixtures. Native UI development is
a separate opt-in action; do not automatically open the installed Obsidian or invoke
its CLI/URI handlers. App-wide restart/crash and persistent-session lifecycle tests require an
approved isolated guest or test machine. Ordinary prototype pane closure and its
owned shell cleanup are approved in the synthetic vault. Read `docs/testing-safety.md` first.
A separate vault and clean environment are not a filesystem sandbox. Never pass
the real Obsidian executable to the generic runtime probe.

## Boundaries

- `packages/protocol`: host-independent wire types and helpers.
- `packages/sidecar`: Node runtime, PTY, and engine integration.
- `packages/client-core`: browser-compatible rendering and input; no Node or Obsidian APIs.
- `apps/obsidian`: Obsidian-specific host adapter.
- `apps/web`: local web client and host gateway.
- `apps/workspace`: React workspace for host and browser guests.

Use devenv/Nix as the toolchain authority and pnpm workspaces for JavaScript dependencies.
The source is MIT. Keep `private: true` in every package until npm publication has been decided.
Record new bundled dependencies in `THIRD_PARTY.md`.
The current checks are `devenv tasks run potty:check` and `devenv test`.
The first includes harness and probe tests (`pnpm test`); the second checks tool versions.
`devenv tasks run potty:bench` runs the PTY and engine probes with fresh test-owned environment
state and retained reports. They cover shell input/resize and engine snapshots,
not a functional terminal product.
The original macOS arm64 probes also run on Linux x64. Add meaningful tests before implementing
new runtime behavior.

Use the cloned Obsidian Ghostty plugin as a behavioral reference only. Do not copy its code,
fork it, or submit upstream pull requests as part of this project. Review ownership and
license obligations before copying code from `frangonf/shitty`.
