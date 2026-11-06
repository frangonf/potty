# potty

A terminal workspace for an Obsidian client and a Node sidecar.

Scaffold only. Terminal behavior is planned in [the PRD](specs/PRD.md).
The intended design uses Ghostty and keeps a browser client and Rust backend as future options.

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
