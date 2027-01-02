# potty

An embeddable terminal workspace for host shells and in-browser Linux, with optional NetBird and Iroh networking.

## Overview

Potty lets you share a project's running shells across the command line,
a browser and a Linux desktop window. The [Obsidian](https://obsidian.md/)
plugin keeps sessions separate by vault.

Apps use [one session API](packages/session/README.md) to start, watch and
reattach to shells. [Node.js](https://nodejs.org/) and [node-pty](https://github.com/lydell/node-pty)
run shells on the host. [Unkernel](https://github.com/pithings/unkernel)
runs Linux inside a browser tab. Both use libghostty-vt through
[ghostty-vt-js](https://github.com/gkoreli/ghostty-vt-js) for terminal emulation.

The [review workspace](apps/review/README.md) runs a prepared pull request
in a disposable browser guest. Open the app and its terminal side by side,
edit a component with live reload or compare the base in another guest.
You can [embed the same runtime and views](docs/review-sdk.md) in your own app.

Web apps can also use [`@potty/netbird`](packages/netbird/README.md) on its own
to open TCP and UDP sockets on a NetBird network. [`@potty/unkernel-netbird`](packages/unkernel-netbird/README.md)
gives a Linux guest access to the same network.

Potty is a pre-release `1.0.0-rc.x` project. Build it from source to try it locally.
See the [roadmap](ROADMAP.md) for `1.0.0-rc.x` workstreams, release gates and candidate explorations,
and the [architecture](docs/architecture.md) for how sessions work.

Try the [Ratatui preview](examples/ratatui/README.md) to compare a failing
job across two interactive builds in browser Linux. The native
[job dashboard](apps/tui/README.md) displays local jobs and receipts.
Both run locally without a Cloudflare account. [Static hosting](services/preview/README.md),
[private case storage](services/cases/README.md) and [remote verification](services/verifier/README.md)
are independent, opt-in experiments.

## Table of contents

- [Why another libghostty wrapper?](#why-another-libghostty-wrapper)
- [Prerequisites](#prerequisites)
- [Install](#install)
- [Quickstart](#quickstart)
- [Review a pull request](#review-a-pull-request)
- [Usage](#usage)
- [Security](#security)
- [Contributing](#contributing)
- [Maintainers](#maintainers)
- [License](#license)

## Why another libghostty wrapper?

Because I wanted reusable glue between terminal and app, started from wanting to yoink my own libghostty-vt into Obsidian and got carried away.

[Coder's Node binding](https://github.com/coder/libghostty-vt-node) turns
terminal output into screen state that a Node.js app can inspect.
[ghostty-vt-js](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#react-and-pty-sessions)
also supports React and reconnecting to a running pseudo-terminal (PTY).
If your app already launches shells, tracks them and decides who can control
them, you can use ghostty-vt-js directly.

Potty handles those jobs for you. Start a shell named `demo` from the CLI.
While you type, a browser can watch the session without changing its size
or sending keystrokes. [Detach in the CLI and take control in the browser](docs/platform.md#try-a-handoff).
The project manager keeps the same shell running, with its working directory,
variables and foreground program intact.

An embedded app can use the same `start`, `watch` and `attach` calls for
[a host project or a browser guest](packages/session/README.md).
The shell stays where it started. A host session can outlive a tab.
Reloading the tab ends a browser guest. You can reopen saved project files
in a fresh guest.

## Prerequisites

Install [Nix](https://nixos.org/download/). The install commands below use the
repository's locked [devenv](https://devenv.sh/getting-started/) CLI.
Use a browser with WebAssembly JavaScript Promise Integration (JSPI) for the demo.

> [!NOTE]
> Tested on macOS arm64 with Chromium. The [development environment](docs/development.md#toolchain)
> supplies Node.js 26 and [pnpm](https://pnpm.io/) 12.

## Install

From the repository root, install the locked dependencies and enter the
development shell.

```sh
export PATH="$(nix-build --no-out-link nix/update.nix -A devenv)/bin:$PATH"
devenv tasks run workspace:install
devenv shell
```

## Quickstart

Build the browser workspace in `dist/workspace/` and start the local demo server.

```sh
pnpm build:workspace
pnpm demo
```

Open the URL printed by the server. This demo runs Linux inside the tab.
At the `potty$` prompt, set a variable.

```sh
message=hello
```

Click **Detach**, then select the same session in the sidebar. Run the
following command to check that the shell kept your variable.

```sh
echo "$message"
```

Expect `hello` on its own line. Press Ctrl+C in the terminal running
`pnpm demo` to stop the server.

> [!WARNING]
> Reloading or closing the page discards running processes and unsaved files.

Try these workflows in the default guest.

- **Save and fork a project.** Run `echo hello > /work/note.txt`. Choose
  **Workspaces…**, give it a name, enter `note.txt`, review and save.
  Reload, then [restore or fork the saved files](docs/specs/browser-workspaces.md).
- **Reproduce a failed check.** Choose **Bundles… → Load example → Run in fresh guest**.
  Download the case and [inspect it in another tab](docs/specs/reproduction.md#try-the-prototype).
  Choose **Run again** to check for the same result.
  For a trusted group, the optional [private R2 exchange](services/cases/README.md)
  accepts reviewed bundles by ID. Uploads are explicit.
- **Repair a failing shell test.** Choose **Bundles… → Test a shell filter**
  and **Load example**. Review and run the script, then **Fork to fix**.
  [Review a patch and rerun both scripts](docs/filter.md) or
  [inspect a CI artifact](docs/case-cli.md). A separate [Cloudflare verifier](services/verifier/README.md)
  can run a reviewed filter remotely with explicit approval.
- **Compare execution targets.** Use **Sort lines** in **Bundles…** and
  download its result. [Inspect it and approve a run](docs/targets.md) with
  `potty target` locally or on an authorized SSH host. Compare the output
  digest with the browser run.

Saves belong to this site and browser profile. Downloads include all selected
bytes. Use non-sensitive test data and keep backups outside browser storage.

## Review a pull request

In the development shell on Linux x64, run the synthetic example.

```sh
pnpm demo:review
```

Open the printed URL in a [compatible browser](docs/review-browsers.md).
Choose **Start review**. In Field notes, try saving a 200-character note,
then choose **Compare base** and try it again. In the candidate's **Files**,
change the limit in `limit.mjs` to 200. Save, restart `api` from **Ports**
and retry. **Changes** lets you export a patch or a new runnable file.

- [Use the workspace](apps/review/README.md), [create a local review](docs/review-cli.md)
  or [open a file offline](docs/review-offline.md).
- [Set up the two GitHub workflows](docs/review-ci.md) for an opted-in
  repository. Operators must clear the runtime and project files for
  distribution. Opening a review link asks for consent to execute it.
- [Embed the SDK](docs/review-sdk.md) without the workspace or try
  [graphical Linux](examples/graphics/README.md) in a separate lab.

See [tested scenarios and remaining limits](docs/specs/reviews.md#delivery-status).
Keep credentials, personal files and real databases out of these examples.

## Usage

Browse the [documentation index](docs/README.md) or look up a command in the
[CLI reference](docs/cli.md).

- [Switch clients on the same host](docs/platform.md#try-a-handoff) or
  [connect to a running Obsidian session](docs/react-workspace.md#handoff-across-clients).
- Embed the [React panel](docs/react-workspace.md) or
  [standalone terminal component](packaging/SDK.md) in a web app.
  [Build the SDK packages locally](docs/react-workspace.md#build-and-install-the-sdk-packages).
  The package manifests disable
  [npm publishing](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#private).
- [Build a custom terminal](docs/external-sdk.md) or try the
  [offline command shell](examples/sdk-shell) with two renderers.
- [Pair two browser guests over Iroh](examples/iroh/README.md) to try a
  file transfer through a local relay. Each guest authorizes one peer.
- [Preview a CI build](examples/branch/README.md) with its server and
  SQLite data running in an offline browser guest.
- [Connect a guest to NetBird](docs/netbird.md) or
  [use the browser sockets directly](packages/netbird/README.md#standalone-browser-sockets).
  The [architecture notes](docs/netbird-architecture.md) explain how the packages fit together.
- [Route model requests through the host](docs/react-workspace.md#use-the-host-connection-for-codex)
  or use the [network SDK](packages/network/README.md) with a cooperating HTTPS service.

## Security

Host shells run with your account permissions. The default profile can load
your shell startup files. Keep gateway links private and read the
[testing precautions](docs/testing-safety.md) before trying the plugin.

## Contributing

Use the [development guide](docs/development.md) to set up a checkout and the
[testing guide](docs/testing.md) to choose checks and report results.
[Issues](https://github.com/frangonf/potty/issues) are welcome. We accept
pull requests from collaborators only. Report vulnerabilities privately
through the [security policy](SECURITY.md).

## Maintainers

[frangonf](https://github.com/frangonf) maintains Potty.

## License

Potty's source uses the [MIT license](LICENSE). Builds include components
under other licenses. Review the [redistribution checklist](THIRD_PARTY.md#before-distributing-builds)
before sharing packages or hosting a browser build.
