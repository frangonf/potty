# Candidate decisions

See the [platform acceptance matrix](platform.md#acceptance) for current evidence
and outstanding gates as of 2026-12-12.

## Runtime and engine

- Keep a separately bundled official Node 26.13.0 runtime for each target platform. Its binary and complete license have recorded hashes and signed-archive
  provenance in [portable-runtime.md](portable-runtime.md). Nix remains the
  development toolchain authority; do not distribute its Node binary.
- Do not change Obsidian's fuses. The tested installation disables `RunAsNode`.
  The separately bundled runtime already passed the host diagnostic.
- Keep `@coder/libghostty-vt-node` at `0.1.0-beta.7` and `@lydell/node-pty` at
  `1.2.0-beta.18`. Keep native prebuilds, spawn helpers, loaders, and license files.
- [libghostty-vt 1.1.0](https://lib.ghostty.org/vt/release-notes.html) shipped on
  December 10 with reflow fixes and additional terminal replies. Coder beta.7
  still embeds Ghostty v1.4.0 (83fb9562). Its [open build update](https://github.com/coder/libghostty-vt-node/pull/62)
  leaves keyboard encoding, paste and reply handling unresolved. Mouse encoding works.
  Keep the exact beta pin because npm latest resolves to beta.0.
- Use WASM in the sidecar and retain the native comparison in the testbench.
  The published [JavaScript wrapper 1.8.1](https://www.npmjs.com/package/@gkoreli/ghostty-vt-js/v/1.8.1)
  ships 1.0.2. [Upstream adopted 1.1.0](https://github.com/gkoreli/ghostty-vt-js/pull/63)
  after publication. A Node smoke check with both modules read styled cells and
  encoded mode-dependent keys using the browser entry without a DOM. Reply and
  paste need private imports. The candidate accepts this maintenance risk with
  exact pins, a 64 KiB reply limit and adapter contracts. Revisit upstream
  exports before upgrading.
- Keep Coder's web terminal as a reference. Both stable 0.4.0 and preview
  0.4.0-next.25.g835eb27 pin Ghostty 5714ed0. Include OSC 8 and resize in
  regression testing based on [issue 240](https://github.com/coder/ghostty-web/issues/240).
  The cause of the originally reported Obsidian hang remains unknown.

## Ownership and transport

- One compatible manager serves a canonical project directory or a vault and plugin path. Each session has one child worker
  that owns its PTY and Ghostty engine. The client receives display snapshots,
  not raw PTY bytes. This is not a measured final process/thread choice.
- Use protocol version 6 over a private Unix socket. Require the exact canonical
  project, launch identity, and version before session control. Restrict the socket
  directory to `0700` and the socket to `0600`; validate owner, type, and messages.
- Allow one controlling client and read-only observers per session. Bound sessions, connections, frames,
  input queues, and pending display output as specified in [the prototype contract](session-prototype.md).
  Coalesce obsolete full snapshots, never PTY bytes before parsing.
- Discover compatible managers and refuse stale or unrecognized endpoints. Do not delete an unknown
  owner's endpoint or restart a manager because a client is incompatible.
- Keep the child-process structure while testing. The [Linux measurements](performance.md)
  show similar throughput across thread placements. The WASM experiment
  handled more styled bytes per second with higher peak memory. Target UI,
  process-tree memory and production queue budgets remain open.

## Session lifetime

- Pane closure detaches. Reopening attaches to the same session while its manager
  and shell remain alive. An exited shell is replaced on the next open.
- Foreground managers stop with the launcher. Obsidian persistence is opt-in.
  Standalone shells, jobs and desktop windows request a persistent manager
  by default. Existing managers keep their lifetime. Isolated acceptance is open. The session switcher can reveal an existing
  pane or attach to a detached session. Limit each session to one controller.
- Confirm all explicit manager stops and restarts. Never infer consent from
  a failed handshake or a stale file.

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
  the normal plugin. Resolve the three selected runtime packages and retain native executable permissions
  and license files. Reject links outside the packaged runtime/dependency trees.
- Refuse existing output and overlapping input/output. Retain failed artifacts for
  inspection rather than deleting or overwriting a previous test package.
- Plugin-file hashes cover regular files. The archive hash also covers
  permissions and installation notes. Neither authenticates the publisher.
- The source is MIT. Repository packages keep `private: true` and are not published to npm.
  See [third-party software](../THIRD_PARTY.md) for bundled licenses. Clean-machine offline
  installation, quarantine/signing, runtime security updates, and other platforms
  are unresolved. BRAT and community-directory distribution remain optional.
