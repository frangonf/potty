# Potty documentation

Pages are grouped by what you need: learn by doing, complete a task, look
something up, or understand a design. Some older pages mix these. Each is
listed under its main purpose.

- [Tutorials](#tutorials)
- [How-to guides](#how-to-guides)
- [Reference](#reference)
- [Explanation](#explanation)
- [Project and history](#project-and-history)

## Tutorials

Start here if you are new to Potty.

1. [Run Linux in a browser tab](../README.md#quickstart)
2. [Move a live shell between the CLI and a browser](platform.md#try-a-handoff)
3. [Review a synthetic pull request](../README.md#review-a-pull-request)

## How-to guides

### Sessions and terminals

- [Run, recover and record sessions and jobs](platform.md)
- [Recover a project session](session-recovery.md)
- [Share a terminal with an agent](agent-sessions.md)
- [Report shell command status](commands.md)
- [Run local terminal-browser panes](pane-scripting.md)
- [Compare a browser run with a local or SSH target](targets.md)

### Failure cases

- [Reproduce a shell filter failure](filter.md)
- [Capture an offline CI check](case-cli.md)

### Embedding

- [Embed a Potty workspace in React](react-workspace.md)
- [Embed an application preview in React](react-preview.md)
- [Build an external terminal](external-sdk.md)
- [Embed a runnable review](review-sdk.md)
- [Embed a Linux framebuffer](graphics-sdk.md)

### Create and open reviews

- [Create a local review from the CLI](review-cli.md)
- [Build an application review](review-artifact.md)
- [Build review artifacts from Node](review-build-sdk.md)
- [Check a browser before opening a review](review-capabilities.md)
- [Open a review offline](review-offline.md)
- [Check a compiled review in an offline browser](review-probe.md)
- [Prepare browser Linux while reading the diff](review-prepare.md)

### Work inside a review

- [Edit and export changes](review-edits.md)
- [Inspect servers and ports](review-ports.md)
- [Open a URL from the terminal](review-terminal-links.md)
- [Read service logs and selected files](review-output.md)

### Connect a review to services

- [Connect one application service](review-connect.md)
- [Use a second review as an API](review-composition.md)
- [Share one review API over Iroh](review-peer.md)
- [Read a browser review API from native Rust](review-native-peer.md)
- [Allow one outbound HTTPS endpoint](review-egress.md)
- [Allow temporary public HTTPS access](review-internet.md)
- [Attach an approved HTTP API](review-gateway.md)
- [Grant temporary NetBird access](review-netbird.md)

### Host reviews

- [Publish a runnable PR from CI](review-ci.md)
- [Serve public previews from static storage](review-static.md)
- [Serve public reviews with Nginx](review-nginx.md)
- [Serve private reviews with Nginx](review-nginx-private.md)
- [Recover a private review store](review-private-storage.md)
- [Reuse public files across pull requests](review-layer.md)

### NetBird

- [Run Linux on NetBird from a static site](netbird.md)

## Reference

- [CLI commands and options](cli.md)
- [Session limits](session-limits.md)
- [CLI JSON contract](cli-contract.md) and its [v1 fixture](contracts/cli-v1.json)
- [Terminal display and input](terminal-input.md)
- [Terminal graphics](terminal-graphics.md)
- [Shell selection policy](shell-policy.md)
- [Session SDK](../packages/session/README.md)
- [React package](../packages/react/README.md)
- [Browser SDK](../packaging/SDK.md)
- [Network SDK](../packages/network/README.md)
- [NetBird sockets](../packages/netbird/README.md)
- [NetBird adapter for Unkernel](../packages/unkernel-netbird/README.md)

## Explanation

- [Architecture](architecture.md)
- [Candidate decisions](decisions.md)
- [NetBird integration decision](netbird-architecture.md)
- [Disposable application previews](review-preview-lifecycle.md)
- [Security policy](../SECURITY.md)

## Project and history

### Contribute

- [Development setup](development.md)
- [Testing guide](testing.md)
- [Test isolation](testing-safety.md)
- [Core testbench](testbench.md)
- [Update policy](update-policy.md)
- [Portable Node runtime](portable-runtime.md)
- [Third-party software](../THIRD_PARTY.md)

### Plans and proposals

- [Roadmap](../ROADMAP.md)
- [Original product plan](../specs/PRD.md)
- [Experiments behind the roadmap](research/README.md)
- [Command checkpoints](research/command-checkpoints.md)
- [Browser Iroh research](research/browser-iroh.md)
- [Unkernel NetBird proposal](unkernel-proposal.md)

Workstream specifications:

- [Runnable reviews](specs/reviews.md)
- [Reproduction](specs/reproduction.md)
- [Browser workspaces](specs/browser-workspaces.md)
- [Distributed execution](specs/distributed-execution.md)
- [Job transcripts](specs/job-transcripts.md)
- [Agent collaboration](specs/agent-collaboration.md)
- [Terminal continuity](specs/terminal-continuity.md)

### Measurements and experiments

- [Headless terminal measurements](performance.md)
- [Sustained output and idle recovery](soak.md)
- [Terminal input regressions](input-load.md)
- [PixelGUI compatibility](pixel-compatibility.md)
- [Saved failure comparison study](reproduction-study.md)
- [Review startup measurements](review-performance.md)
- [Review browser checks](review-browsers.md)
- [Review service compatibility](review-compatibility.md)
- [Review property tests](review-properties.md)
- [Review over the NetBird relay](review-netbird-relay.md)
- [Next.js review](review-next.md)
- [Django review](review-django.md)
- [FastAPI disk experiment](review-python.md)
- [Node startup pack](review-node.md)
- [Review startup pack](review-warm.md)
- [Streamed startup packs](review-segments.md)
- [Vite startup reads](review-vite-profile.md)
- [Acceptance reports](../reports/acceptance/README.md)

### Source and notice records

- [Browser runtime sources](review-sources.md)
- [Derived source kit](review-derived-sources.md)
- [Rust source supplement](review-rust-sources.md)

### Historical pages

These describe earlier builds. Do not use them for current behavior. The
Obsidian page also keeps the diagnostic fixture procedure that the
[testbench guide](testbench.md) refers to.

- [Sidecar feasibility](history/feasibility.md)
- [Obsidian local development](history/obsidian-local-dev.md)
- [Session manager prototype](history/session-prototype.md)
- [Phase 1 test handoff](history/phase-1-testing.md)
- [Original Obsidian 1.0 candidate](history/1.0-acceptance.md)
