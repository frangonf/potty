# Runtime and dependency update policy

This policy governs how Potty updates its bundled runtimes, terminal engines,
JavaScript and GitHub Actions dependencies, Nix toolchain inputs, and optional
guest or integration components during the `1.0.0-rc.x` pre-release track.

## Scope and support model

Potty is a pre-release candidate maintained on `main` only
([security policy](../SECURITY.md)). There are no release branches, backports,
auto-updaters, or silent end-user downloads. Maintainers update dependencies in
pull requests, verify required CI checks, and rebuild packages explicitly from
a recorded commit.

## Update cadence and review gates

| Component class                                                                              | Mechanism                                                      | Cadence & cooldown                                 | Auto-merge                                                    | Required verification before merge / release                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bundled Node.js runtime (`node` 26.x)                                                        | Manual maintainer PR ([portable runtime](portable-runtime.md)) | On security advisories or planned Node 26 releases | Never                                                         | Verify `SHASUMS256.txt.asc` with `gpgv` against pinned `nodejs/release-keys`, record archive + `bin/node` + `LICENSE` SHA-256, update `testbench/clients.sh` and [portable runtime](portable-runtime.md), rebuild packages                               |
| Terminal engines & native addons (`unkernel`, `@gkoreli/ghostty-vt-js`, `@lydell/node-pty*`) | Dependabot `engine` group (`.github/dependabot.yml`)           | Weekly, 7-day cooldown                             | Never                                                         | Manual review, `pnpm check`, `pnpm bench`, `pnpm bench:clients`, budget check ([performance](performance.md)), and coordinated source/notice updates in `packaging/sources.mjs`, `apps/workspace/src/alpine.ts`, and [THIRD_PARTY.md](../THIRD_PARTY.md) |
| General npm & GitHub Actions dependencies                                                    | Dependabot `npm` and `github-actions` groups                   | Weekly, 7-day cooldown                             | Patch/minor on `>=1.0.0`; patch only on `0.x` (never `0.0.x`) | `Project checks` (including `dependency-review-action` and `pnpm check:licenses`), `macOS ARM64 checks`, `Workflow policy` (`actionlint`, `zizmor`, `gitleaks`), `Linux desktop smoke`                                                                   |
| Development toolchain (`devenv.lock`, `nix/toolchain.nix`)                                   | Monthly `.github/workflows/nix-update.yml` PR                  | Monthly (1st of month)                             | Never                                                         | Review tool version diff (`Node`, `pnpm`, `Go`, scanners), `headless.yml`, `netbird.yml`; update Go pin in `packaging/netbird.mjs` and `devenv.yaml` / [development guide](development.md) if changed                                                    |
| Browser guest images, NetBird, Rust examples, optional Cloudflare verifier                   | Manual maintainer PR                                           | On need or security advisory                       | Never                                                         | Re-verify GPL-2.0 source archive (`pnpm package:sources` + `SHA256SUMS`), `node packaging/alpine-inventory.mjs` on Alpine changes, Go module license/AGPL checks in `packaging/netbird.mjs`, and [THIRD_PARTY.md](../THIRD_PARTY.md) notices             |

## Automated security and license gates

Every pull request and dispatched update branch runs the required Linux
`Project checks` job (`.github/workflows/headless.yml`), which enforces:

- **Vulnerability gate:** `actions/dependency-review-action` fails on any newly
  introduced `high` or `critical` vulnerability across `runtime`, `development`,
  and `unknown` scopes.
- **License gate:** `pnpm check:licenses` fails on any dependency license not
  explicitly reviewed in `packaging/licenses.mjs`.
- **Workflow and history policy:** `Workflow policy` runs `actionlint`,
  `zizmor`, and full-history `gitleaks` scanning.

## Urgent security updates

When a high or critical vulnerability affects a bundled runtime (for example an
official Node.js advisory), a terminal engine, or a shipped dependency:

1. Bypass the 7-day Dependabot cooldown with an explicit maintainer pull
   request on `main`.
2. Re-verify upstream provenance (signed checksums for Node.js, lockfile hashes
   for npm/Cargo/Go, and pinned git commits/checksums in `packaging/sources.mjs`
   for browser guest components).
3. Run the full automated acceptance checks (`pnpm check`, `pnpm bench`, and
   `pnpm bench:clients`, plus `pnpm bench:netbird-relay` or `pnpm bench:branch`
   when those components change).
4. Rebuild affected packages from the merged commit into new output
   directories, regenerate `SHA256SUMS`, record the revision in a dated
   [acceptance report](../reports/acceptance/), and instruct users to save work
   and restart running managers after replacing the package.

## Upgrades, compatibility, and rollback

- **Explicit replacement:** Users install, upgrade, and remove Potty packages
  manually. Packaged runtimes never download binaries or updates at runtime.
- **Protocol boundary:** The sidecar descriptor (`ipc/manager.json`) records
  the protocol version (`wire.VERSION`). If a newer client discovers a manager
  running an incompatible version, it refuses the connection with
  `Incompatible sidecar` rather than signaling or deleting the endpoint, so the
  user can reconnect with the matching build, save work, and stop the manager
  cleanly before upgrading.
- **State separation and rollback:** Session state lives under
  `$XDG_STATE_HOME/potty` (falling back to `~/.local/state/potty`), outside the
  installed package directory and outside any Obsidian vault. Retaining the
  previous verified archive allows directory-level rollback without modifying
  or discarding user notes.

See [THIRD_PARTY.md](../THIRD_PARTY.md#before-distributing-builds) for the
pre-distribution checklist and [platform acceptance](platform.md#acceptance)
for per-target release criteria tracked in
[#76](https://github.com/frangonf/potty/issues/76) and
[#146](https://github.com/frangonf/potty/issues/146).
