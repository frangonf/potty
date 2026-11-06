# potty

A terminal workspace for an Obsidian client and a Node sidecar.

Workspace scaffold with headless PTY and Ghostty feasibility probes. There is no
runnable terminal plugin yet. See [the feasibility report](docs/feasibility.md) for
results on macOS arm64 and the current Obsidian launch blocker.
Terminal features, a browser client, and a Rust backend remain planned in [the PRD](specs/PRD.md).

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
