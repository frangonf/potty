# Prototype decisions

Status: 2026-12-04. These decisions describe the current feasibility prototype,
not a finished terminal or a public release. See [the PRD](../specs/PRD.md) for
product requirements and [the testing handoff](phase-1-testing.md) for open gates.

## Runtime and engine

- Keep a separately bundled official Node 26.13.0 runtime for the macOS arm64
  prototype. Its binary and complete license have recorded hashes and signed-archive
  provenance in [portable-runtime.md](portable-runtime.md). Nix remains the
  development toolchain authority; do not distribute its Node binary.
- Do not change Obsidian's fuses. The tested installation disables `RunAsNode`.
  The separately bundled runtime already passed the host diagnostic.
- Keep `@coder/libghostty-vt-node` at `0.1.0-beta.7` and `@lydell/node-pty` at
  `1.2.0-beta.18`. Keep native prebuilds, spawn helpers, loaders, and license files.
- As of 2026-12-04, upstream [libghostty-vt 1.0.2](https://lib.ghostty.org/vt/release-notes.html)
  is the latest stable release, but Coder beta.7 still bundles the older Ghostty
  v1.4.0 engine. Potty does not automatically receive the newer engine's changes.
  Coder published no later tag, commit, or open pull request.
- Wait for Coder to adopt a released `libghostty-vt` tag. Review actual Node APIs
  at the next compatibility milestone. A stable upstream ABI alone does not
  supply keyboard encoding, mode-aware paste, or terminal replies in this binding.
  Consider a local extension or sidecar WASM only if an API gap blocks acceptance.
- Record `@gkoreli/ghostty-vt-js` 1.1.0 as the E2 reference candidate. Do not add
  it as a dependency now. It is a JavaScript binding over the official
  `libghostty-vt` WASM module, with an MIT license. It ships the signed
  `ghostty-vt-1.0.2-small.wasm` without changes. Its SHA-256 is equal in upstream
  `SHA256SUMS`, in an independent download, and in the published npm archive.
  Its runtime code calls the key encoder, paste, the mouse encoder, and reply
  handlers, which E1 lacks.
- Do not use its session host or its headless entry point as they are. The session
  host decodes PTY bytes and sends text to the client for parsing. This conflicts
  with NFR-01 and with byte delivery. The headless entry point returns styled text,
  not cells. The cell-level wrapper is not a public entry point. Reply callbacks
  run synchronously inside `ghostty_terminal_vt_write` through a WASM function table.
- Treat the candidate as young. It was first published on 2026-09-20, has one npm
  maintainer, and its changelog reports one consumer. It shipped breaking changes
  in minor version 1.1.0. No WASM build includes Kitty graphics. Evaluate the
  candidate only when an API gap blocks the next acceptance milestone. Give it the
  same compatibility and performance tests as E1. Then compare a JavaScript key
  mapper on E1, this package's engine bridge, and a local bridge over the official
  module. The [PRD](../specs/PRD.md) lists the limits in Section 5.2.
- The 2026-12-04 search found no other JavaScript binding that combines a released
  `libghostty-vt` tag with key, paste, and reply APIs. The search was not exhaustive.

## Ownership and transport

- One plugin instance owns one Node manager. Each session has one child worker
  that owns its PTY and Ghostty engine. The client receives display snapshots,
  not raw PTY bytes. This is not a measured final process/thread choice.
- Use protocol version 3 over a private Unix socket. Require the exact canonical
  vault, launch identity, and version before session control. Restrict the socket
  directory to `0700` and the socket to `0600`; validate owner, type, and messages.
- Allow one controlling client per session. Bound sessions, connections, frames,
  input queues, and pending display output as specified in [the prototype contract](session-prototype.md).
  Coalesce obsolete full snapshots, never PTY bytes before parsing.
- Refuse an existing endpoint, including a stale socket. Do not delete an unknown
  owner's endpoint or restart a manager because a client is incompatible.
- Keep the tested child-process structure for now. The PRD's event-loop/worker
  comparison, latency distributions, CPU/memory measurements, and production
  queue budgets remain open. No faster architecture is claimed.

## Session lifetime

- Pane closure detaches. Reopening attaches to the same session while its manager
  and shell remain alive. An exited shell is replaced on the next open.
- Plugin unload stops the manager and its workers. There is no app-independent
  service, app-restart persistence, idle-exit policy, or crash recovery.
- Do not imply that the prototype satisfies the PRD's restart-persistence
  requirement. That needs another ownership design and isolated lifecycle tests.
- Session listing exists in the protocol, not as a complete multi-session UI.
  Separate Obsidian windows can start separate managers; discovery is not implemented.

## Shells, state, and testing safety

- Normal `potty` defaults to the effective account shell, not inherited `SHELL`.
  An absolute executable override takes precedence; invalid choices produce an
  error without fallback. Recognized user shells load login/interactive startup files.
- Keep **Clean environment** as a separate option. The guarded diagnostic always
  uses clean Bash. Automated tests use synthetic HOME/TMP/XDG and startup files.
  Agents must not inspect or copy personal startup files.
- Store normal-plugin state outside the vault under `$XDG_STATE_HOME/potty`, or
  `~/.local/state/potty` when unset or relative. Guarded state stays in its fixture.
  Both modes retain the current user's filesystem permissions; neither is a sandbox.
- Keep native UI operations explicit and scoped to the approved synthetic vault.
  Artifact preparation must not open/register Obsidian or use active-vault defaults.
  App-wide restart/crash tests remain deferred to an approved isolated guest or
  test machine. See [testing-safety.md](testing-safety.md).

## Private offline packaging

- `pnpm package:obsidian` assembles source JavaScript and a **trusted** portable
  runtime/dependency bundle into `potty/`, with `INSTALL.md` and `SHA256SUMS`.
  It does not download, build native code, authenticate inputs, or install the plugin.
- Share one source-file layout with the guarded fixture preparer. Exclude probes,
  diagnostic entry points, synthetic vault data, and personal configuration from
  the normal plugin. Preserve dependency symlinks, native executable permissions,
  and license files. Reject links outside the packaged runtime/dependency trees.
- Refuse existing output and overlapping input/output. Retain failed artifacts for
  inspection rather than deleting or overwriting a previous test package.
- Plugin-file hashes provide integrity, not publisher authentication. Relative
  symlinks are not regular-file checksum entries; a tarball checksum covers the
  complete archive, including link metadata and installation notes.
- This is a private macOS arm64 test artifact. Repository packages remain private
  and `UNLICENSED`. Public redistribution/license review, clean-machine offline
  installation, quarantine/signing, runtime security updates, and other platforms
  are unresolved. BRAT and community-directory distribution remain optional.
