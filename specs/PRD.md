# PRD — Potty: a Ghostty-Powered Terminal for Obsidian and the Web

- **Date:** 2026-11-04
- **Status:** Draft; Phase 1 is ready for further user testing, not complete. The [host diagnostic](../docs/obsidian-local-dev.md) passed inside Obsidian 1.15.0 on macOS arm64 using a bundled official Node runtime. The [session-manager prototype](../docs/session-prototype.md) has headless detach/reattach coverage and was deployed to the approved synthetic vault on 2026-11-12. A standalone offline test package now has relocated headless verification. Physical-keyboard/visual acceptance, live reconnect acceptance, clean-machine installation, and performance evaluation remain open. App-restart persistence and full terminal compatibility are not implemented. See the [Phase 1 handoff](../docs/phase-1-testing.md) and [decisions](../docs/decisions.md).
- **Author:** Fran (frangonf)
- **Product:** Potty is a terminal stack. A local Node sidecar owns pseudo-terminals and a Ghostty-based engine. The first client is an Obsidian plugin. A browser client is a future goal.
- **Writing target:** Plain technical English, guided by ASD-STE100. Formal compliance has not been verified. See Section 1.1.

### Name and naming rules

`potty` is a name based on PTY and tty. It pairs with `frangonf/shitty`, a terminal for remote SSH sessions. Potty starts with local shells.

1. `potty` names the host-neutral terminal stack.
2. The proposed Obsidian plugin ID is `potty`. The proposed display name is "Potty Terminal". Do not use the existing `ghostty-terminal` ID.
3. Host clients can use suffixes, for example `potty-obsidian` and `potty-web`.
4. Verify the plugin ID, repository name, npm package names, and npm scope before release. A package lookup alone does not prove that an npm scope is available.

---

## 1. Purpose

This document defines the first Potty product and its future options.
It separates decisions from assumptions that need tests.

Prioritize terminal correctness, security, performance, reliability, and useful reuse.
Evaluate new approaches when they can improve these goals. Measure them before claiming an advantage.
Manual installation with packaged native dependencies is acceptable.
Obsidian community-directory and BRAT distribution are optional.
Neither is a condition for the first release or a reason to choose a weaker architecture.

### 1.1 Writing conventions

Use plain technical English, guided by ASD-STE100.
Formal compliance with its rules and dictionary has not been verified.
Use short sentences, name the responsible component, and use one term for each concept.
Keep requirements separate from investigations, test results, and future options.
Preserve technical names and code identifiers exactly.

### 1.2 Technical terms

| Term                         | Meaning in this document                                                                                                                                                            |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sidecar                      | The separate local Node process that manages PTYs, sessions, and the terminal engine.                                                                                               |
| PTY                          | A pseudo-terminal. It connects a shell or child program to terminal input and output.                                                                                               |
| Session                      | A sidecar-managed PTY, its shell or child program, and its terminal engine state.                                                                                                   |
| Client                       | The component that sends user input to the sidecar and displays snapshots. The first client runs in Obsidian.                                                                       |
| Client core                  | Browser-compatible rendering and input code, independent of Node and Obsidian APIs.                                                                                                 |
| Host adapter                 | Code that connects the client core to host-specific services, such as Obsidian commands and local transport.                                                                        |
| Terminal engine              | The component that parses PTY output and maintains terminal state, including the screen and active modes.                                                                           |
| Authoritative terminal state | The engine state maintained by the sidecar. The live client displays this state; it does not maintain a separate engine.                                                            |
| Snapshot                     | Data that describes the terminal display at a particular update. The protocol must define its supported fields. A display snapshot is not necessarily a complete engine checkpoint. |
| Full snapshot                | A snapshot that the client can display without earlier visual updates.                                                                                                              |
| Partial update               | A change that requires an earlier snapshot or update. It is not the first delivery format.                                                                                          |
| Checkpoint                   | Saved engine state sufficient to resume compatible replay from a known position. The format is future work.                                                                         |
| Attach; detach; reattach     | Start receiving a session's display updates; stop receiving them without ending the session; attach again to that session.                                                          |
| Session persistence          | Keeping live sessions available after the client disconnects or Obsidian restarts. It requires the sidecar and machine to remain running.                                           |
| Scrollback                   | Earlier terminal lines retained for viewing after they leave the visible screen.                                                                                                    |
| Terminal modes               | Settings selected by the child program that affect terminal behavior, such as keyboard encoding, mouse tracking, and bracketed paste.                                               |
| Terminal query response      | Bytes that the terminal sends back to a child program in response to its query.                                                                                                     |
| Backpressure                 | Slowing the producer when a queue cannot accept more data, instead of silently dropping PTY bytes.                                                                                  |
| Snapshot coalescing          | Replacing obsolete queued full snapshots with a newer full snapshot. This does not permit dropping bytes before the engine parses them.                                             |
| Obsidian renderer process    | The process that runs the Obsidian user interface and the plugin's client code.                                                                                                     |
| Client renderer              | Code in the client core that draws terminal snapshots. It is not the terminal engine.                                                                                               |
| ABI                          | Application binary interface: the calling conventions and data layouts used between compiled components.                                                                            |
| WASM                         | WebAssembly, a compiled module format that can run in browsers and other compatible runtimes.                                                                                       |
| VT                           | Virtual terminal. Here, it refers to terminal control sequences and the behavior they specify.                                                                                      |
| Key-to-echo latency          | The elapsed time from a key input to the visible terminal response. The measurement method remains to be defined.                                                                   |
| Sustained-output workload    | A test that continuously produces terminal output. Its rate, duration, and terminal dimensions must be recorded.                                                                    |

## 2. Background

### 2.1 The problem

Obsidian hung while the user tested `lavs9/obsidian-ghostty-terminal`. The cause of the hang is not yet established. The installed plugin and the local checkout have not been compared or profiled in the affected Obsidian session.

The checkout connects PTY output to `ghostty-web`. The `ghostty-web` write path feeds the WASM parser synchronously on the renderer thread. It schedules rendering separately. This design can add work to the Obsidian UI thread, but it does not prove the cause of the reported hang.

Reproduce and profile the behavior before attributing the hang to a particular component. Potty should still be tested under sustained terminal output.

### 2.2 The engine landscape

The original observations below come from the review on 2026-11-04.
The 2026-11-11 review confirmed a stable C ABI and official WASM artifacts in `libghostty-vt` 1.0.
As of 2026-12-04, upstream `libghostty-vt` 1.0.2 is the latest stable release.
It was released on 2026-11-24.
Potty's pinned Node binding still bundles the older Ghostty v1.4.0 engine and lacks required input/reply APIs.
Keep the exact dependency versions. Wait for Coder to adopt a released library tag.
A dependency update does not itself establish API coverage.
Refer to the [engine release policy](../docs/session-prototype.md#engine-release-policy).
Versions and availability can change.

- The source tag `v0.4.0` of `coder/ghostty-web` points its Ghostty submodule at commit `5714ed0`, dated 2025-12-01. The reviewed `main` branch used the same pin. This comparison does not prove which Ghostty changes affect VT behavior, or establish the build provenance of an installed plugin.
- `@coder/libghostty-vt-node` is a beta Node-API binding. Its reviewed release pins Ghostty `v1.4.0`. Its public API includes feed, resize, snapshots, and mouse encoding. The reviewed API does not expose a key encoder.
- `@gkoreli/ghostty-vt-js` 1.1.0 is a JavaScript binding over the official `libghostty-vt` WASM module. The 2026-12-04 review recorded it as the E2 reference candidate, not a selected dependency. Its runtime code uses the key encoder, paste, the mouse encoder, and reply handlers. Section 5.2 lists its limits.
- `frangonf/shitty` uses Rust bindings to `libghostty-vt`. It owns the Ghostty engine on a dedicated thread and sends versioned snapshots to its client.
- JetBrains uses libghostty for terminal parsing and state while the IDE handles rendering. `herdr` and `cmux` are other examples of native Ghostty integration.
- xterm.js is a mature alternative. A fair performance and feature comparison requires tests with the target workload.

These examples are references. They do not establish that a particular architecture is unique, free of hangs, or suitable for every host.

### 2.3 The decision

Build a new project. Do not patch or fork `lavs9/obsidian-ghostty-terminal`. Do not submit code or pull requests upstream as part of this plan.

Use the cloned plugin to understand its behavior and identify issues. Do not copy its code. A future community submission is optional. See Section 8.

Choose a **Node sidecar** for the first implementation:

1. The sidecar owns local PTYs, sessions, and the terminal engine.
2. The Obsidian client sends input and renders terminal snapshots.
3. The client and sidecar use a versioned local protocol.

The sidecar moves engine work out of the Obsidian renderer. It does not by itself guarantee responsiveness. Performance and memory limits need tests.

Keep a Rust sidecar as a future option. `frangonf/shitty` is a reference for that option. Do not assume that a Rust implementation, browser client, or alternate engine can be substituted without adaptation and compatibility tests.

## 3. Goals and non-goals

### 3.1 Goals

- Provide a local terminal in an Obsidian pane.
- Keep Obsidian responsive under the tested output workloads.
- Keep live sessions available across pane close and Obsidian restart while the sidecar and machine remain running.
- Use a Ghostty-based engine for terminal state. Test the input and response APIs needed by real applications.
- Use no Python in the product and require no user-side compilation.
- Support Obsidian theme colors, keyboard focus, selection, and clipboard use.
- Keep the client, protocol, and sidecar separate enough to support future reuse.

### 3.2 Non-goals for the first release

- An Obsidian mobile plugin, SSH transport, or a browser client.
- Windows support before its PTY, engine, and distribution paths have been tested.
- Split panes inside a terminal view. Obsidian can provide workspace splits.
- Multi-client control, session recording, service mode, or a Rust sidecar. A GPU renderer is not required for the first release. Evaluate it if measurements show a rendering bottleneck.
- Recovery of running programs after sidecar failure or machine reboot.

These items can be future goals. Their inclusion here does not commit a release date.

## 4. Requirements

These requirements describe the planned product, not implemented behavior.
In Sections 4.1 and 4.2, **must** identifies a required behavior or constraint.
A **goal** is provisional. An **option** is not required for the first release.
Section 4.3 contains future work only.

### 4.1 Functional requirements

FR-01 through FR-16 apply to the first release.
Feasibility work is separate in Section 4.4. Acceptance checks are outlined in Section 4.5.

| ID    | Requirement                                                                                                                                                                                                                                                                   |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-01 | The Obsidian plugin must open a terminal view in a workspace leaf. The view must support the applicable tab, split, sidebar, and window locations. The exact supported locations remain to be verified.                                                                       |
| FR-02 | The Obsidian host adapter must connect to an existing compatible sidecar before it starts another sidecar.                                                                                                                                                                    |
| FR-03 | The sidecar must start a local shell on a PTY. It must pass output to the engine as bytes when the PTY API supports byte output.                                                                                                                                              |
| FR-04 | The sidecar must parse live terminal output and send current snapshots to the client. The first implementation must send full snapshots. Partial updates are an option only if measurements justify them.                                                                     |
| FR-05 | The client must send input events to the sidecar. The sidecar must encode these events for the active terminal modes.                                                                                                                                                         |
| FR-06 | The client and sidecar must support mouse input when the child program enables mouse tracking. The sidecar must encode mouse events for the active terminal modes.                                                                                                            |
| FR-07 | The user must be able to close a terminal view and attach to its live session again while the sidecar remains running.                                                                                                                                                        |
| FR-08 | With session persistence enabled, the sidecar must keep live sessions available when Obsidian quits. The client must reconnect after Obsidian restarts. This requires the sidecar and machine to remain running. Sessions need not survive a sidecar crash or machine reboot. |
| FR-09 | When a client attaches, the sidecar must send a full snapshot of the current terminal display. The sidecar must send subsequent updates in order, without a gap after that snapshot. The client must not reconstruct a live display from a truncated output tail.             |
| FR-10 | The client and sidecar must apply the documented font, color, cursor, scrollback, and shell settings. The product documentation must identify the supported subset of Ghostty configuration. That subset remains to be defined.                                               |
| FR-11 | The Obsidian plugin must provide an "Open terminal here" file-explorer command. The command must start a shell in the selected folder.                                                                                                                                        |
| FR-12 | The Obsidian plugin must provide settings for the shell, appearance, scrollback, and session lifetime. A custom socket path is optional. If provided, the host adapter and sidecar must validate it before use.                                                               |
| FR-13 | The Obsidian plugin must provide controls to stop or restart the sidecar. Before either action ends live sessions, the plugin must warn the user and require confirmation.                                                                                                    |
| FR-14 | The client must support text selection, system clipboard copy, and paste. The sidecar must use bracketed paste when the child program enables that mode.                                                                                                                      |
| FR-15 | The client and sidecar must negotiate a protocol version when they connect. The client must report an incompatible sidecar. It must not automatically restart that sidecar or end its sessions.                                                                               |
| FR-16 | The client core must not use Obsidian or Node.js runtime APIs. Host adapters must provide transport and other host-specific services.                                                                                                                                         |

### 4.2 Non-functional requirements

| ID     | Requirement                                                                                                                                                                                                                                           |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NFR-01 | The Obsidian client must not parse live PTY bytes. The sidecar must maintain the authoritative terminal state. A separate browser-side WASM engine is an option for a future offline replay client.                                                   |
| NFR-02 | The client and sidecar must meet responsiveness, terminal correctness, and memory limits under a documented sustained-output test. Numeric limits remain to be selected from measurements on the target machine and a baseline.                       |
| NFR-03 | The performance tests must measure key-to-echo latency on an idle target machine and under output load. An idle latency below 50 ms is a provisional goal, not a verified limit.                                                                      |
| NFR-04 | The product must require neither Python nor compilation by the user. Installation without a separately installed Node runtime is a goal. The runtime and packaging tests in Section 6 must establish whether that goal is feasible.                   |
| NFR-05 | The Obsidian plugin manifest must set `isDesktopOnly: true`. The product documentation must list the tested OS, architecture, and Obsidian versions.                                                                                                  |
| NFR-06 | The transport must allow only local connections by default. The host adapter and sidecar must restrict socket access and validate all received messages. The sidecar must not open a network listener by default.                                     |
| NFR-07 | The protocol must have a version and must not expose engine-specific internal objects. A Rust sidecar is a future option that requires compatibility tests.                                                                                           |
| NFR-08 | The source code must remain reviewable. Releases must comply with dependency licenses, including native dependencies. Any community submission must also comply with Obsidian policy.                                                                 |
| NFR-09 | The Obsidian renderer process must not load PTY or Ghostty native dependencies. The Obsidian host adapter may use desktop Node APIs for local transport.                                                                                              |
| NFR-10 | The sidecar and client must limit their queues and memory use. The sidecar must deliver all PTY output bytes to the engine in their original order. It must apply backpressure when necessary. Obsolete visual snapshots may be combined or replaced. |
| NFR-11 | The client and sidecar must treat terminal output as untrusted and potentially sensitive. Future recording features must treat recorded data the same way. Link, clipboard, retention, and file-permission rules remain to be defined and tested.     |
| NFR-12 | The client must support keyboard navigation. The product documentation must state accessibility limits. A text or screen-reader-accessible representation must be evaluated before public release.                                                    |

### 4.3 Future requirements

FR-17 through FR-19 do not apply to the first release.
They describe possible later work, not release commitments.

| ID    | Future work                                                                                                                                                                                                                                       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-17 | Offer session recording only when the user enables it. Investigate a browser replay viewer. Before implementation, define recording completeness, resize events, retention, and playback compatibility.                                           |
| FR-18 | Investigate an optional launchd or systemd service. The service could start at boot and stay active when idle. A restarted service must not claim to restore an earlier live PTY or program.                                                      |
| FR-19 | Record session metadata throughout each session. Before implementation, define commit frequency, crash-loss limits, retention, and privacy. After a crash, show only committed history. Metadata alone is neither a recording nor a live session. |

### 4.4 Feasibility work and implementation choices

Complete the relevant Phase 1 investigations before selecting the integration.

- For FR-02 and NFR-04, test sidecar startup from the target Obsidian installation. Test the Node runtime, local socket connection, native modules, process lifetime, and reconnection.
- For FR-03, evaluate `@lydell/node-pty` first. Record whether the PTY API provides byte output.
- For FR-05, FR-06, and FR-14, test E1 for keyboard encoding, mouse encoding, paste, and terminal query responses. Section 5.2 defines E1 and E2.
- For NFR-02, NFR-03, and NFR-10, compare engine work on the sidecar event loop with an engine owned by a worker thread. Select queue and memory limits from the measurements.
- For NFR-07, test protocol compatibility before describing a Rust sidecar as a compatible replacement.

### 4.5 Acceptance checks and unresolved criteria

These checks outline the evidence needed. They are not implemented tests or a complete test specification.
Record the target platform, test procedure, expected result, and observed result for each check.
Resolve the open criteria before claiming that the related requirements pass.

| Area                        | Related requirements                  | Required evidence or unresolved criterion                                                                                                                                                                                           |
| --------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Views and settings          | FR-01, FR-10–FR-12                    | Test each supported workspace location and the selected-folder command. Define and test the supported settings.                                                                                                                     |
| Shell and input             | FR-03–FR-06, FR-14                    | Test shell input, Unicode, keyboard modes, mouse tracking, bracketed paste, and terminal query responses. Include `tmux`, Neovim, and at least one coding agent. The exact protocol and application coverage remains to be defined. |
| Session lifetime            | FR-02, FR-07, FR-08                   | Test view closure, reattachment, and Obsidian restart while the sidecar remains running. Test multiple Obsidian windows. Define the idle-exit and cleanup rules.                                                                    |
| Snapshot delivery           | FR-04, FR-09, NFR-10                  | Check the display after attachment and resize. Test ordered updates and a slow client. Verify that no PTY bytes are silently dropped to reduce rendering work.                                                                      |
| Compatibility and shutdown  | FR-13, FR-15, NFR-07                  | Test version mismatch, user confirmation, sidecar stop and restart, and stale socket paths. An incompatible connection must not automatically end live sessions.                                                                    |
| Performance                 | NFR-02, NFR-03, NFR-10                | Use the workloads in Section 5.2.1. Select numeric responsiveness, latency, queue, and memory limits before evaluating acceptance. The 50 ms idle latency goal remains provisional.                                                 |
| Security and accessibility  | FR-12, NFR-06, NFR-11, NFR-12         | Define and test message validation, socket access, custom paths, links, and clipboard behavior. Test keyboard navigation and evaluate accessibility limits. Define retention rules before adding stored terminal data.              |
| Installation and boundaries | FR-16, NFR-04, NFR-05, NFR-08, NFR-09 | Test an offline manual installation on each supported platform. Check the manifest, native dependencies, package boundaries, license notices, and platform documentation. Confirm whether a separate Node installation is needed.   |

## 5. Architecture

### 5.1 Components

```text
+-----------------------------+      local socket      +-----------------------------+
| Obsidian renderer           | <--------------------> | Node sidecar                |
| - Obsidian view and adapter | snapshots, input,      | - session and PTY ownership |
| - client-core renderer      | resize, lifecycle      | - Ghostty engine adapter    |
| - focus, theme, clipboard   |                        | - bounded queues            |
+-----------------------------+                        +-----------------------------+
```

The sidecar owns the authoritative terminal state. The client draws snapshots. A client disconnect does not by itself stop an active session.

Evaluate a native Ghostty binding in the Node sidecar first. Compare parsing on the sidecar's event loop with an engine owned by a worker thread. Use a worker only if its responsiveness or isolation benefits justify the extra cost and complexity. Assign each engine instance to one thread. Test that the chosen native modules support this threading model.

For the first implementation, retain active sessions when the client disconnects, unless the user chooses to stop them. When no clients or sessions remain, the sidecar can exit after an idle period. Specify the final lifetime and cleanup behavior during the feasibility work. Coordinate multiple Obsidian windows so that they do not accidentally create competing sidecars.

### 5.1.1 Shell selection

The approved product default is the effective user's configured shell.
An explicit executable path takes precedence over that default.
The selector uses OS account metadata, not an inherited `SHELL` environment variable.
Invalid paths produce errors. They do not cause a silent fallback to another shell.

Keep a separate clean test mode with fixed Bash, test-owned environment directories, and no personal startup files.
The guarded development plugin must explicitly use that mode.
User mode does not change the account's shell setting or process privileges.

The prototype plugin offers a user shell (default) and a clean environment in its settings.
User mode passes login and interactive flags to recognized shells and inherits the user environment.
Settings apply to new sessions only. Live acceptance in Obsidian remains open.
Refer to the [shell selection policy](../docs/shell-policy.md).

### 5.2 The engine module

Evaluate the options behind a small engine interface. The interface must cover the behavior proven necessary by tests, not just the methods that are convenient to expose.

- **E1 — retained candidate:** `@coder/libghostty-vt-node`, pinned at `0.1.0-beta.7`. Wait for Coder to adopt a released `libghostty-vt` tag. Then inspect and test its Node APIs for mode-aware keyboard input, paste, terminal-generated responses, snapshots, scrollback, and lifecycle. Do not build a custom binding or expand the basic JavaScript key mapper merely because upstream released a new version. Reconsider integration only when an API gap blocks the next acceptance milestone.
- **E2 — deferred research option:** official `libghostty-vt` 1.0 WASM artifacts now provide a concrete upstream starting point. A JavaScript bridge and the same compatibility/performance tests as E1 are still required. If E1 blocks acceptance, compare a local binding extension with WASM inside the sidecar. Do not move live PTY parsing into the Obsidian renderer. `coder/ghostty-web` remains a reference, not a drop-in replacement.
- **E2 — reference candidate (2026-12-04):** `@gkoreli/ghostty-vt-js` 1.1.0 is a JavaScript binding over the official `libghostty-vt` WASM module, under the MIT license. It is a reference to evaluate, not a selected dependency. Keep the E1 pin.
  - **Verified facts:** The package ships `ghostty-vt-1.0.2-small.wasm` without changes. Its SHA-256 `db63f0ed3525b5b562bdc80158bdca2bbdc1e978f8db5baf28d0db56b3fbdc2a` is equal in upstream `SHA256SUMS`, in an independent download, and in the published npm archive. Its `release.json` records the tag, commit, URL, and minisign public key, and a weekly job reports new stable releases. Its runtime code calls the key encoder, `ghostty_terminal_paste`, the mouse encoder, and the reply handlers, including `GHOSTTY_TERMINAL_OPT_WRITE_PTY`. It runs headless on Node.js 22 or later and has no runtime dependencies.
  - **Limits for Potty:**
    - Its session host decodes PTY bytes and sends text to the client, where the engine parses them. This is the opposite of NFR-01 and conflicts with byte delivery in FR-03.
    - Its headless entry point returns styled text lines, plain text, HTML, or ANSI, not a cell grid. The cell-level wrapper is part of the browser entry point and is not a public entry point.
    - Reply callbacks run synchronously inside `ghostty_terminal_vt_write`, through a WASM function table. Test this path under sustained output, resize, and reattachment before use.
    - The project is new. It was first published on 2026-09-20, has one npm maintainer, and its changelog reports one consumer. It released 1.0.0 on 2026-12-03 and 1.1.0 on 2026-12-04 with breaking changes in a minor version.
    - No WASM build of `libghostty-vt` includes Kitty graphics, because it needs an operating-system clock. Any E2 path inherits this limit.
  - **When to evaluate:** Evaluate the candidate at the milestone defined for E1, when an API gap blocks acceptance. Give it the same compatibility and performance tests as E1. Then compare three paths: a JavaScript key mapper on E1, this package's engine bridge inside the sidecar, and a local bridge over the official WASM module.

`frangonf/shitty` is a reference for the required behaviors and test cases. Its Rust engine uses Ghostty's key encoder. A JavaScript implementation is not directly reusable from it. No upstream change or pull request is planned for either engine option.

### 5.2.1 Performance evaluation

Compare options on the same target machine where practical. Record the OS, architecture, Obsidian version, terminal dimensions, and workload. Test an interactive coding agent, a full-screen terminal application, sustained output, resize, and multiple sessions.

Measure key-to-echo latency, UI event-loop delay, CPU, memory, output throughput, and reattach time. Report median and tail latency as well as correctness failures. Compare with the cloned plugin and an xterm.js-based baseline where practical. `frangonf/shitty` can inform a separate comparison, but account for its different host and SSH transport.

Measure the native and WASM integration paths when both are viable. Evaluate worker threads, binary frames, partial updates, or GPU rendering only against a demonstrated bottleneck. Preserve terminal correctness and bounded memory. Do not assume that any one of these options is faster without a test.

### 5.3 Proposed wire protocol

The protocol is a proposed contract, not a final schema. Use a local transport adapter in Obsidian. Keep a browser-compatible transport boundary for a future client.

- The client starts each connection with `hello { protocolVersion, clientId }`. The sidecar returns its version and supported protocol version.
- If the protocol versions are incompatible, the client reports the problem. It does not stop or restart the existing sidecar without user confirmation.
- Support `spawn`, `list`, `attach`, `detach`, `input`, `resize`, and `kill` operations.
- When a client attaches, the sidecar sends a full snapshot and a sequence number. It sends subsequent updates in order, without a gap during attachment. A newer full snapshot may replace obsolete visual updates, as described below.
- Send session exit and error events. Add title, bell, and other terminal events only when their behavior is verified.
- Limit message sizes and validate all requests. Protect session control from unauthorized local access.
- On Unix, the sidecar uses a private directory owned by the user. The directory has mode `0700`.
- The sidecar restricts socket access to the owner, for example with mode `0600`. The host adapter and sidecar validate ownership before using the socket path.
- Define how the host adapter and sidecar detect stale sockets. Specify the ownership checks required before removing a stale socket path.
- Define equivalent access controls before adding Windows support.

Full snapshots are the first delivery format. A slow client can skip obsolete full snapshots and receive a newer one. If partial updates are added, define per-client sequence tracking and a full-snapshot resynchronization path. Never drop PTY bytes before they reach the engine merely to reduce rendering work. Backpressure can slow the child process. Measure and document this effect.

The first release needs one controlling client per session. Future multi-client support must define input ownership and resize behavior. One PTY has one active row and column size.

### 5.4 Reference use from the cloned plugin

Use `lavs9/obsidian-ghostty-terminal` as a behavioral reference only. Its view lifecycle, focus, keyboard, mouse, settings, and configuration behavior can inform tests and design questions. Implement Potty's code independently.

Do not copy its Python PTY helper, config parser, handlers, or other code. Do not fork it or submit an upstream pull request.

### 5.5 The Rust option (future)

A later sidecar could use Rust, `libghostty-vt`, and a PTY library such as `portable-pty`. `frangonf/shitty` provides engine, input, snapshot, and rendering references. Its snapshots are self-contained. Information about changed rows helps its client decide what to redraw.

This is not the first implementation. A Rust sidecar would need its own build, packaging, protocol adapter, and compatibility tests. Do not assume that it can replace the Node sidecar without other changes.

The reviewed `frangonf/shitty` repository uses AGPL-3.0. Confirm ownership, contributor rights, and license obligations before copying or extracting its code. React and DOM-based code may be reusable in Obsidian, but host dependencies and licensing must be reviewed first.

### 5.6 Repository layout

Start with one repository and workspace packages. The paths below are directory names. The proposed npm package names are separate and require availability checks.

```text
potty/
+-- packages/
|   +-- protocol/       # message types and protocol helpers
|   +-- sidecar/        # PTY, sessions, engine adapter, local transport
|   +-- client-core/    # renderer, selection, input; no host APIs
+-- apps/
    +-- obsidian/       # view, commands, settings, host adapters
    +-- web/            # possible future browser client
```

Proposed package names are `@potty/protocol`, `@potty/sidecar`, and `@potty/client-core`, subject to scope availability. Packages can remain private until there is a real external consumer.

1. `client-core` must not import Obsidian or Node.js runtime APIs.
2. `sidecar` must not import Obsidian APIs.
3. `protocol` must not import either implementation.
4. Add automated import-boundary checks during implementation.

One repository lets client and protocol changes land together. A second repository is optional if a real consumer or release process later justifies it. A second client does not by itself require a repository split.

Use devenv and Nix for the development toolchain and tasks. Keep the initial setup small. Commit `devenv.lock` and `pnpm-lock.yaml` when the scaffold is approved. Do not add mise as a second tool-version authority. See `docs/development.md` for the current scaffold commands. Native builds and portable release artifacts remain separate feasibility work.

### 5.6.1 Release pipeline

The Obsidian app package should build the client and sidecar separately. The current prototype has a [standalone manual test package](../docs/phase-1-testing.md) with source JavaScript, a bundled official runtime, and native dependencies. It is not a public release pipeline. An eventual **manual** installation might have this shape:

```text
potty/                        # manually installed plugin directory
+-- manifest.json
+-- main.js
+-- styles.css                 # if needed
+-- sidecar/
    +-- sidecar.cjs
    +-- native dependencies/  # layout determined by tested loaders
```

The sidecar can use JavaScript. However, `@lydell/node-pty` and the E1 Ghostty binding use compiled native modules. Include and test their loaders, platform packages, and helper files. Do not assume that a JavaScript bundle includes these native files. A package layout tested on one OS is not sufficient evidence for another OS.

The tested Obsidian 1.15.0 build disables Electron's `runAsNode` fuse.
Its executable is not a usable Node sidecar runtime.
Do not change its fuses. Do not retry the generic runtime probe against the installed app.
The guarded plugin successfully launched a separately packaged official Node 26.13.0 runtime.
Keep that launch path for the prototype.
Release tests must still cover clean-machine offline installation, quarantine/signing, security updates, and packaging for each platform.
Refer to the [portable runtime results](../docs/portable-runtime.md) and [host evidence](../docs/obsidian-local-dev.md).

Obsidian's documented community installer downloads `main.js`, `manifest.json`, and optional `styles.css`. The reviewed BRAT code also handles those files. Neither establishes that the proposed sidecar directory is installed. The primary release can use a manual offline package with the required native files. Test that package on each supported platform.

Community-directory and BRAT support are optional. Resolve their installation and policy questions only if those distribution paths are pursued. Do not silently download executable dependencies. Provide dependency versions and checksums with manual releases.

### 5.7 Browser reuse and replay

A normal browser page cannot directly start an arbitrary shell or PTY on the host. A browser can run WASM programs or an emulated system. With user permission, it may also access selected files through browser APIs. Those models are different from running the user's host shell in the vault.

A future browser client could use a WebSocket transport to connect to an explicitly configured sidecar or remote service. It would need authentication, origin checks, encrypted transport, and an access-control design. A browser client is not included in the first release.

A future offline replay viewer could use a compatible WASM engine to play a complete recording or a recording with a valid checkpoint. It must also account for resize events and recording version compatibility. A truncated raw byte tail is not a reliable terminal-state checkpoint.

### 5.8 Session lifetime and failure limits

Long-running programs can benefit from client-independent PTY ownership. The limits are:

| Event            | Intended behavior                                     | Limit                                                                                                        |
| ---------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| View close       | Reattach to a live session.                           | The sidecar and machine must still be running.                                                               |
| Obsidian restart | Reconnect to the sidecar when persistence is enabled. | OS or sidecar termination can still end or orphan processes.                                                 |
| Sidecar failure  | Report that the live session is unavailable.          | A restarted sidecar does not restore the old PTY. Optional persisted records may be incomplete.              |
| Machine reboot   | Start a new service or sidecar if configured.         | The old live PTY and workload do not continue on that machine. Workload recovery requires its own mechanism. |

Running a sidecar on another machine can isolate work from a local UI restart. It does not make the workload survive failure or reboot of the machine that actually runs it. Bell or title events alone do not prove that an agent has finished.

## 6. Plan

Protect real notes, personal configuration, CLI registration, and Neovim integration.
Follow [test isolation](../docs/testing-safety.md).
The user approved local diagnostic tests in the exact guarded synthetic vault.
The approval also includes ordinary keyboard, resize, and pane-closure tests for the first prototype.
A disposable vault is not a filesystem sandbox.
App-wide restart/crash and persistent-session lifecycle tests require an approved isolated guest or test machine.
The user also approved the normal `potty` plugin in that synthetic vault, including user-shell startup files and outside-vault state. Automated tests still use synthetic configuration only.
Prepare artifacts without automatically opening Obsidian, reloading plugins, or running live persistent-session lifecycle tests.
Do not inspect or copy personal configuration.
The [core testbench](../docs/testbench.md) does not launch Obsidian.
Neovim is outside its current scope.

### Phase 1 — Feasibility and skeleton

Progress as of 2026-11-12:

- Native loading, bundled-runtime host launch, and the first interactive shell path have test evidence.
- The current source adds a versioned Unix socket manager and session listing.
- Headless tests verify attach/detach, full-snapshot reattachment, validation, and bounded output.
- Each session uses one existing PTY/engine child worker. This is not the final production process structure.
- Source settings select a user shell (default) or a clean environment for new sessions. The guarded diagnostic stays locked to clean Bash. Live acceptance remains open.
- The session-manager source was deployed to the approved synthetic vault. This is not live reconnect acceptance.
- A standalone offline plugin package passes relocated headless shell, resize, detach/reattach, and cleanup checks with the official runtime.
- Live reconnect, physical-keyboard/visual acceptance, clean-machine installation, and performance acceptance remain open.

Refer to the [prototype contract](../docs/session-prototype.md), [decisions](../docs/decisions.md), and [Phase 1 testing handoff](../docs/phase-1-testing.md).
The handoff maps the remaining Phase 1 work without treating later-phase features as completed.
Finish the approved live acceptance checks.
Use the required approval and isolation to test live reconnect.
Measure latency, memory, and slow-client behavior.
Keep the exact engine dependency version while you wait for Coder.
Review binding APIs when the terminal-compatibility milestone requires them.

1. Reproduce and profile the reported Obsidian hang if the original test environment is available. Record what was tested. Do not delay the Potty prototype until the cause is known.
2. Test Node sidecar startup from the target Obsidian installation. Check the Electron fuse, native module ABI, process lifetime, and reconnect behavior.
3. Test a manual offline install that includes the sidecar and its native dependencies. Document the exact target OS and architecture. Community installation is not a condition for this phase.
4. Test E1 with a PTY and the required terminal behavior. Record unsupported API behavior before choosing a local native binding extension or evaluating E2. Evaluate `@lydell/node-pty` first, as specified in Section 4.4.
5. Use the `frangonf/potty` workspace scaffold from Section 5.6. Implement the Obsidian adapter only after the first target is feasible. Use the official Obsidian sample plugin as a starting reference, subject to its license.
6. Add a minimal local protocol, version handshake, sidecar session manager, and browser-compatible client boundary. Start with a full snapshot.
7. Measure the event-loop and worker-thread options using the workloads in Section 5.2.1. Keep the simplest option that meets the measured goals.

Exit criteria:

- The tested installation opens a local shell.
- A client can disconnect and reattach while the sidecar remains running.
- The test report identifies unsupported behavior and packaging limits.

### Phase 2 — Functional local terminal

1. Complete the engine adapter using the chosen, tested path. Support terminal-generated replies and mode-aware input required by the test applications.
2. Add bounded output handling and backpressure. Coalesce full snapshots before considering partial updates.
3. Add resize, mouse input, session list, attach, and detach.
4. Test shell input, Unicode, bracketed paste, terminal queries, `tmux`, Neovim, and at least one coding agent.
5. Measure latency, UI responsiveness, memory, CPU, throughput, and reattach time under the workloads in Section 5.2.1. Test both normal and slow clients.

Exit criteria:

- The applicable acceptance checks in Section 4.5 pass on the first supported platform.
- The user interface meets the responsiveness limits selected from the measurements.
- No live PTY bytes are silently dropped to reduce rendering load.

### Phase 3 — Obsidian integration and reliability

1. Add selection, clipboard behavior, scrollback, focus handling, and Obsidian theme integration.
2. Define and test how the client opens links from untrusted terminal output. Document supported terminal features and accessibility limits.
3. Test sidecar shutdown, incompatible versions, stale sockets, app restart, and cleanup after the last session ends.
4. Test daily use before setting a release date. Evaluate Windows separately; do not claim it works before testing.

Exit criteria:

- The user can complete the documented daily-use scenarios.
- The client reports failures and unsupported features instead of silently ignoring them.

### Phase 4 — Distribution

1. Publish a documented manual installation for the tested platform, with its native dependencies, versions, and checksums.
2. Document permissions, files accessed outside the vault, supported platforms, dependency licenses, and session cleanup.
3. Optionally investigate BRAT and Obsidian community distribution later. Neither path is a condition for the manual release or the selected architecture.

### Possible later work

- Rust sidecar or adapter, using lessons from `frangonf/shitty`.
- Browser and phone clients, with an explicit transport and security design.
- Multiple clients per session, with input and resize ownership rules.
- Opt-in recording, a metadata journal, and a static replay viewer.
- Optional service mode and headless session control.
- Detached notifications, based on a verified completion signal rather than bell or title alone.
- Image protocol support, additional platforms, and possible SSH integration.

## 7. Risks and mitigations

| Risk                                                             | Effect                                                               | Mitigation                                                                                                                                |
| ---------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| E1 does not expose required terminal APIs.                       | Incorrect shell or agent behavior.                                   | Test queries, modes, input, paste, and snapshots before committing to it. Evaluate a local extension or E2 only after measuring the gaps. |
| A current Ghostty WASM build needs patch or API work.            | The fallback takes longer than expected.                             | Prototype the actual build and integration. Do not promise a one-command upgrade.                                                         |
| Obsidian cannot start the sidecar with its own Node runtime.     | Installation requires another Node runtime or another launch method. | Test the target build and fuse first. Evaluate alternatives only if necessary.                                                            |
| The installer does not deliver sidecar files and native modules. | BRAT or community installation fails.                                | Test manual distribution first. Resolve the store path with documented installer behavior and reviewer guidance.                          |
| Local socket access is too broad.                                | Another user or process can control shells.                          | Restrict the socket and directory, validate messages, and do not expose network access by default. Same-user compromise remains a limit.  |
| Output or snapshot queues grow without bounds.                   | Memory growth or UI stalls.                                          | Set and test queue limits, backpressure, and snapshot coalescing.                                                                         |
| Recordings contain secrets.                                      | Sensitive data remains on disk or is shared.                         | Make recording opt-in. Define permissions, retention, deletion, and a clear warning.                                                      |
| Sessions remain after the user leaves.                           | Unwanted processes continue.                                         | Expose session status and explicit stop controls. Exit when idle under the chosen lifetime policy.                                        |
| Code reuse has license or store-policy conflicts.                | License violations block release; store rules can block listing.     | Write the cloned plugin's replacement code independently. Review `frangonf/shitty` ownership and AGPL obligations before code reuse.      |

## 8. Obsidian policy and distribution

Manual distribution is the primary path. Listing in the Obsidian community directory is optional. It is not a condition for release. The directory policies below apply if Potty seeks listing. They are not a claim of approval. Dependency licenses and security requirements apply regardless of distribution.

- Desktop Node.js and Electron API use requires `isDesktopOnly: true`.
- Obsidian's developer policy says a divergent new project should not inherit code from an existing plugin without explicit permission. Potty will implement its own code and will not copy the cloned plugin.
- Disclose access to files outside the vault and disclose any remote network services. A general-purpose terminal can access outside files.
- Obsidian's policy prohibits plugins from installing or updating themselves or their dependencies. Check proposed packaging and any extraction mechanism against this rule before submission.
- The standard installer documents only `main.js`, `manifest.json`, and optional `styles.css`. Native sidecar distribution remains unresolved for the community directory.
- Clean up plugin-owned listeners and connections on unload. If sessions persist separately, make that behavior clear and provide a way to stop them. Confirm reviewer acceptance before submission.
- Comply with the licenses of all dependencies and any reused code.

## 9. References

Version and popularity observations below are from the 2026-11-04 review, unless a bullet gives the 2026-12-04 review date. Recheck them before use. A reference is not a claim that its implementation solves Potty's requirements.

### 9.1 The starting points

- Cloned plugin, behavioral reference only: https://github.com/lavs9/obsidian-ghostty-terminal
- Engine and client reference app: https://github.com/frangonf/shitty
- `shitty` engine: https://github.com/frangonf/shitty/tree/main/src-tauri/src/engine
- `shitty` snapshot format: https://github.com/frangonf/shitty/blob/main/src-tauri/src/engine/snapshot.rs
- `shitty` license: https://github.com/frangonf/shitty/blob/main/LICENSE

### 9.2 Ghostty core

- Ghostty upstream: https://github.com/ghostty-org/ghostty
- Unstable `libghostty-vt` C header: https://github.com/ghostty-org/ghostty/blob/main/include/ghostty/vt.h
- Full libghostty C header: https://github.com/ghostty-org/ghostty/blob/main/include/ghostty.h
- Mitchell Hashimoto, "Libghostty Is Coming": https://mitchellh.com/writing/libghostty-is-coming
- Parser and terminal C API discussion: https://github.com/ghostty-org/ghostty/discussions/11348
- Default modes discussion: https://github.com/ghostty-org/ghostty/discussions/13474
- libghostty-vt release notes: https://lib.ghostty.org/vt/release-notes.html
- libghostty-vt 1.0.2 checksums: https://release.files.ghostty.org/libghostty-vt/1.0.2/SHA256SUMS
- libghostty-vt WebAssembly example: https://github.com/ghostty-org/ghostty/tree/main/example/wasm-vt

### 9.3 Engine bindings and packages

- Ghostty web terminal: https://github.com/coder/ghostty-web
- Ghostty web npm package: https://www.npmjs.com/package/ghostty-web
- Ghostty web WASM build script: https://github.com/coder/ghostty-web/blob/main/scripts/build-wasm.sh
- Rust bindings: https://github.com/uzaaft/libghostty-rs
- Rust crate: https://crates.io/crates/libghostty-vt
- Node bindings: https://github.com/coder/libghostty-vt-node
- Node bindings npm package: https://www.npmjs.com/package/@coder/libghostty-vt-node
- JavaScript binding over the official WASM module, E2 reference candidate: https://github.com/gkoreli/ghostty-vt-js and https://www.npmjs.com/package/@gkoreli/ghostty-vt-js
- PTY candidate: https://www.npmjs.com/package/@lydell/node-pty
- PTY candidate source and platform packaging: https://github.com/lydell/node-pty
- Upstream node-pty: https://github.com/microsoft/node-pty

### 9.4 Terminal and agent products reviewed

- JetBrains terminal and libghostty: https://blog.jetbrains.com/platform/2026/10/jetbrains-terminal-now-uses-ghostty/
- Herdr: https://github.com/herdrdev/herdr and https://herdr.dev/
- cmux: https://github.com/manaflow-ai/cmux
- Ghostling, the minimal libghostty example: https://github.com/ghostty-org/ghostling
- Orca, an Electron and xterm.js comparison: https://github.com/stablyai/orca and https://www.onorca.dev/
- Web terminal: https://github.com/code-yeongyu/web-terminal
- Pi web terminal extension: https://github.com/picassio/pi-ghostty-web
- GPUI and Ghostty walkthrough: https://xuanwo.io/2026/01-gpui-ghostty/
- Portal for Emacs: https://github.com/xiaoxinghu/portal
- Ghostty WebGPU experiment: https://github.com/ShaulLavo/ghostty-webgpu
- ghostty-web-nu: https://github.com/cablehead/ghostty-web-nu
- Piodide: https://github.com/daugasauron/piodide
- JSLinux: https://bellard.org/jslinux/
- v86: https://github.com/copy/v86
- Wasmer: https://wasmer.io/

`code-yeongyu/web-terminal` includes a replay-tail implementation. A tail boundary does not by itself prove that prior terminal state can be reconstructed.

### 9.5 Obsidian and Electron documentation

- Obsidian developer documentation: https://docs.obsidian.md
- Official sample plugin: https://github.com/obsidianmd/obsidian-sample-plugin
- Plugin guidelines: https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines
- Plugin submission requirements: https://docs.obsidian.md/Community+directory/Submission+requirements+for+plugins
- Developer policies: https://docs.obsidian.md/Community+directory/Developer+policies
- Plugin submission and release assets: https://docs.obsidian.md/Plugins/Releasing/Submit+your+plugin
- `isDesktopOnly` reference: https://docs.obsidian.md/Reference/TypeScript+API/PluginManifest/isDesktopOnly
- Developer documentation source: https://github.com/obsidianmd/obsidian-developer-docs
- Community releases: https://github.com/obsidianmd/obsidian-releases
- Electron `runAsNode` fuse: https://www.electronjs.org/docs/latest/tutorial/fuses#runasnode

### 9.6 Obsidian examples

- Terminal plugin: https://github.com/polyipseity/obsidian-terminal
- Local REST API plugin: https://github.com/coddingtonbear/obsidian-local-rest-api
- BRAT: https://github.com/TfTHacker/obsidian42-brat
- Reviewed BRAT release-file handling: https://github.com/TfTHacker/obsidian42-brat/blob/main/src/features/BetaPlugins.ts

These examples do not guarantee approval of Potty's distribution, sidecar lifetime, or security model.

### 9.7 Version evidence

- The reviewed `ghostty-web` npm stable tag was `0.4.0`. Its source tag and the reviewed `main` branch pointed their Ghostty submodule at `5714ed0`.
- The reviewed `@coder/libghostty-vt-node` beta was `0.1.0-beta.7`. Its npm archive included macOS arm64, Linux arm64, and Linux x64 prebuilds. The reviewed README listed Windows as unsupported initially.
- The reviewed `frangonf/shitty` checkout pinned Rust `libghostty-vt` `0.2.2`.
- 2026-12-04 review: `libghostty-vt` 1.0.2 was released on 2026-11-24. Between `vt-1.0.1` and `vt-1.0.2`, files under `include/` changed only in comments and version macros. No function signature changed. The release includes two WASM modules and `SHA256SUMS`.
- 2026-12-04 review: `@coder/libghostty-vt-node` remained at `0.1.0-beta.7`, with no later tag, commit, or open pull request. Its build pins Ghostty commit `83fb9562` (`v1.4.0`). Its npm `latest` tag points at `0.1.0-beta.0`. Only the `beta` tag is beta.7, so an unpinned install does not get the reviewed version.
- 2026-12-04 review: `@gkoreli/ghostty-vt-js` 1.1.0 ships the official `ghostty-vt-1.0.2-small.wasm`. See Section 5.2 for the checked hash and the limits.
- 2026-12-04 review: the search found no other JavaScript binding that combines a released `libghostty-vt` tag with key, paste, and reply APIs. The search was not exhaustive. `ghostty-webgpu` 0.3.38 builds its own WASM from upstream `main`. `@wterm/ghostty` 0.6.1 and `@adhdev/ghostty-vt-node` 1.0.82 do not call the key-encoder or paste APIs. `@adhdev/ghostty-vt-node` uses AGPL-3.0-or-later and ships a library named `libghostty-vt.0.1.0.dylib`. `@termless/ghostty-native` 0.11.0 pins Ghostty `v1.4.0`. `libghostty-vt`, `libghostty-vt-node`, `khostty-libghostty-vt-wasm`, and `@slopus/ghostty-wasm` had no release after 2026-09-24.
- Upstream Ghostty's repository-wide commit count is not a measure of missing VT features. Confirm package build provenance and relevant API behavior before making freshness claims.

### 9.8 Verification notes

- The cloned source was inspected, but the reported Obsidian hang was not profiled.
- Obsidian policy and release documentation were reviewed. Community acceptance has not been confirmed.
- Electron documents a fuse that can disable `ELECTRON_RUN_AS_NODE`. The 2026-11-06 feasibility probe found `RunAsNode` disabled in the installed Obsidian 1.15.0. Native modules passed under the development Node runtime and a separately packaged official Node runtime, not Obsidian's runtime. See `docs/feasibility.md` and `docs/portable-runtime.md`.
- A prototype sidecar, engine worker, browser-compatible canvas client, and Obsidian adapter now have behavioral tests. A private standalone plugin package has relocated headless verification. Production TypeScript entry points remain empty; no recording format or public release is implemented.

## 10. Open questions

1. Host launch with a separately bundled official Node runtime passed. Will the complete package pass live reconnect acceptance and offline installation on a clean target machine?
2. Does E1 provide the required modes, input encoding, terminal responses, scrollback, and events? If not, what is the smallest maintainable integration? Can the E2 reference candidate supply a cell-level snapshot and safe reply callbacks inside the sidecar, or is a local bridge smaller?
3. If community distribution is pursued later, how can its installer deliver the sidecar and native dependencies? Is an approved path available?
4. What are the measured responsiveness, latency, and memory budgets on the first supported platform?
5. Which parts of `frangonf/shitty` can be reused directly after ownership, license, and host-dependency review?
6. What recording and replay format can preserve the necessary terminal state, dimensions, and privacy guarantees?
7. If multiple clients are added, which client owns input and PTY dimensions?
8. Are the proposed Potty plugin ID, repository name, npm scope, and package names available for use?
