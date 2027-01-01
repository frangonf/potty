# Edit a React component in a Linux guest

The ordinary Field notes review uses a compiled React page and one Hono
server with synthetic SQLite data. Selecting development mode adds a Vite
server on guest loopback. The guest runs both servers with no package
installation, Internet access or host mounts.

## Build and verify

Use the [development shell](../../docs/development.md#toolchain) with locked
dependencies. From the repository root:

```sh
export POTTY_VITE_BASE="$(nix-build --no-out-link nix/review-vite.nix)"
pnpm bench:review-vite
```

[The packer input](../../docs/review-artifact.md) is in
`dist/review-vite-app/`. Give the trusted runtime installer the separate
`base.erofs` from `POTTY_VITE_BASE`. Select it only for development.
The [manifest](app.json) requests 512 MiB and two guest ports. A plain
Node image can run the normal preview. It lacks the second launcher.

- **3000** serves Hono and SQLite. The compiled preview uses the same
  [build and seed](../branch/build.mjs) as the branch experiment.
- **5173** serves Vite from the current guest directory, normally
  `/tmp/potty-app`. The [launcher](runtime/serve.mjs) avoids loading a
  project config, environment file or plugins. Dependencies in this
  example are bundled into an ES module during packaging. The Vite
  server handles JSX transforms, file watching and hot updates. It
  proxies `/api` to Hono on the same guest.

Try this in the development guest shell:

```sh
sed -i 's/Field notes/New title/' /tmp/potty-app/Card.jsx
```

[The root component](server/main.jsx) explicitly accepts updates to
[Card.jsx](server/Card.jsx). The heading can change without remounting
the form. Edits to other modules may reload the page. This example does
not provide automatic React Fast Refresh or arbitrary package resolution.

The [guest check](../../testbench/review-vite.ts) uses the actual ARM64
image, the installed review files, the API, transformed modules, Vite's
client and a WebSocket handshake inside guest loopback. It verifies
`js-update` messages after a selected-file write and a shell edit, then
requests the changed module. Timings use a disk already in memory and
exclude the browser and network transfer. The [packed consumer](../../testbench/review-sdk.ts)
also verifies visible updates in a Chromium frame, a retained unsent form
field, a second tab, a refresh, a reset and cleanup. Pass `--development`
when invoking the packed test directly.

The preview routes the same-host `/__vite_hmr` socket with its query string
and `vite-hmr` subprotocol. Requests travel over a bounded channel to a
worker that owns a raw guest loopback socket. It supports text and binary
messages up to 1 MiB, one unacknowledged message in each direction and up
to eight active connections per view or sixteen per guest. Socket access
ends with the view, owner or service generation. Only declared guest ports
are eligible. The shim rejects Vite's direct fallback to the reviewer's
host. Keep the display's CSP and static host restrictions in place.
Do not rely on a JavaScript compatibility shim to enforce isolation.

## Image maintenance

[The Nix recipe](../../nix/review-vite.nix) repacks the locked Node image
and adds a [separate pnpm workspace](runtime/pnpm-workspace.yaml) under
`/opt/vite`. The ordinary image and its read plan remain unchanged.
The new image has its own digest. Keep it outside PR-controlled files.

For a reviewed dependency upgrade, change the exact version in
`runtime/package.json` and run `pnpm install --ignore-scripts --lockfile-only`
inside that directory. Review the lock changes, architecture choices and
licenses. Refresh the Nix fixed-output hash with `pkgs.lib.fakeHash` and
the reviewed result, rebuild and repeat the guest check. The image
contains the packages' notice files. Review their bundled components,
including the ARM64 binaries, and the base image's corresponding sources
before sharing. Keep this experiment private. See
[third-party software](../../THIRD_PARTY.md).
