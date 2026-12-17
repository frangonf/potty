# potty

**Test candidate, not a finished product.** See the [December review plan](docs/review.md)
for the combined NetBird and job result build, the matching Shitty and
bsnotes checkouts, and the remaining acceptance tests.

Potty is a standalone terminal workspace. Open a shell in a project,
detach, then pick it up in a Linux desktop window, browser or terminal.
The same Node sidecar and Ghostty engine also power an Obsidian Desktop plugin.
Browser apps can embed the [React panel and session SDK](docs/react-workspace.md)
or use the [framework-independent terminal component](packaging/SDK.md).

Run `pnpm build:workspace` and `pnpm demo` in the development shell to
try the React app with Linux running inside the browser. Use a JSPI-capable
browser. Reloading discards this guest. Use a host manager for access from
multiple devices.

For a static Linux terminal on your private network, build the
[NetBird workspace](docs/netbird.md) with `pnpm build:netbird`. The tab
runs the peer. Your existing NetBird services handle connectivity.
Embed [the browser socket client](packages/netbird/README.md) independently
or [add networking to an Unkernel guest](packages/unkernel-netbird/README.md).
The [architecture notes](docs/netbird-architecture.md) compare the socket
adapter with Unkernel's packet tunnel.

For browser coding agents, use the [host gateway](docs/react-workspace.md#use-the-host-connection-for-codex)
to send model requests through the machine running Potty. The
[network SDK](packages/network/README.md) also supports direct browser
requests to a cooperating HTTPS service. Both modes leave general guest
networking disabled.

**[Platform 1.0.0-rc.1](docs/platform.md)** is a private Linux x64 candidate.
For a first run with the extracted `bin` directory on your PATH, open two
terminals in the same disposable directory. Keep `potty serve --clean` running
in the first. In the second, run the following commands.

```sh
potty new --name demo
potty attach demo
```

Press Ctrl+] to detach. Run `potty desktop` or `potty web` to continue.
Save your work before `potty stop --yes` ends all sessions in that project.
The default profile can load your shell startup files. Clean mode still
runs with your account permissions.

See [platform acceptance](docs/platform.md#acceptance), [performance results](docs/performance.md),
[testing safety](docs/testing-safety.md) and [the product plan](specs/PRD.md).

## Development

Install [Nix](https://nixos.org/download/) and [devenv](https://devenv.sh/getting-started/).
The required devenv version is in `devenv.yaml`.

```sh
devenv tasks run workspace:install
devenv tasks run potty:check
```

See [development notes](docs/development.md) for the layout and checks.
Maintained by [frangonf](https://github.com/frangonf).

## Contributing

[Issues](https://github.com/frangonf/potty/issues) are welcome. Pull requests
are restricted to collaborators. Report vulnerabilities privately as
described in the [security policy](SECURITY.md).

## License

[MIT](LICENSE). Builds bundle software under other licenses, including a
GPL-2.0 Linux kernel. See [third-party software](THIRD_PARTY.md) before
redistributing one. The workspace packages are not published to npm.
