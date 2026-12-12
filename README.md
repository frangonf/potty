# potty

A terminal workspace for an Obsidian client and a Node sidecar.

This repository contains native PTY/Ghostty probes and a guarded Obsidian terminal prototype.
Native launch passed on macOS arm64 with a separately packaged Node runtime.
The current source adds a [session manager](docs/session-prototype.md) with headless detach/reattach tests.
The November prototypes were deployed to a synthetic vault. The updated package
passed a Linux x64 smoke test with a simulated host. Live reconnect acceptance remains open.
See [headless engine and PTY measurements](docs/performance.md) for the WASM comparison.
See the [offline package and acceptance checklist](docs/phase-1-testing.md).

Production entry points remain empty.
App-restart persistence and full terminal compatibility remain incomplete.
Refer to the [feasibility report](docs/feasibility.md) and [local development guide](docs/obsidian-local-dev.md) for test results and limits.
The product plan is in [the PRD](specs/PRD.md).

## Development

Install [Nix](https://nixos.org/download/) and [devenv](https://devenv.sh/getting-started/).
The required devenv version is in `devenv.yaml`.

```sh
devenv tasks run workspace:install
devenv tasks run potty:check
```

See [development notes](docs/development.md) for the layout and checks.
Maintained by [frangonf](https://github.com/frangonf). Discuss changes before expanding the scaffold.

## License

A project license has not been selected. All workspace packages are private.
