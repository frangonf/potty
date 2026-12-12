# potty

Potty runs local shell sessions in Obsidian Desktop tabs and splits.
The [private 1.0.0-rc.1 candidate](docs/1.0-acceptance.md) is ready for manual
evaluation in a synthetic vault. It includes a Node sidecar, Ghostty WASM
workers, a canvas terminal, a session switcher and an opt-in lifetime setting.

Linux x64 headless tests and a simulated host smoke passed with real PTYs and
tmux. Desktop acceptance, isolated restart testing and license review are open.
See [performance results](docs/performance.md), [testing safety](docs/testing-safety.md)
and [the product plan](specs/PRD.md).

## Development

Install [Nix](https://nixos.org/download/) and [devenv](https://devenv.sh/getting-started/).
The required devenv version is in `devenv.yaml`.

```sh
devenv tasks run workspace:install
devenv tasks run potty:check
```

See [development notes](docs/development.md) for the layout and checks.
Maintained by [frangonf](https://github.com/frangonf).

## License

A project license has not been selected. All workspace packages are private.
