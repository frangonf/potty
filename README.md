# potty

A terminal workspace for an Obsidian client and a Node sidecar.

Workspace scaffold with headless PTY/Ghostty feasibility probes and a guarded,
test-only Obsidian terminal prototype. Native launch passed on macOS arm64 using
a separately packaged Node runtime. See [the feasibility report](docs/feasibility.md)
and [local development guide](docs/obsidian-local-dev.md) for measured results and
validation limits. Production entry points remain empty; persistent sessions and
full terminal compatibility remain unimplemented. The product plan is in
[the PRD](specs/PRD.md).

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
