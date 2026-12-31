# Parcel board

This private integration fixture runs three independent processes inside
one disposable Linux guest. Start it with `pnpm demo:review:services`
from the repository root, select **Parcel board** and choose **Start
review**. The SDK serves the entry document. The
[Go HTTP service](files.go) serves the browser's compiled Vue code and
stylesheet from the guest. The [Express service](parcels.mjs) owns a
small in-memory parcel list. A separate [Hono service](events.mjs) emits
scanner updates through HTTP streaming and server-sent events.

The [manifest](app.json) requests offline execution. The three ports bind
only to guest loopback. Parcel names and scanner events are synthetic.
There is no database, upload, network provider, credential, host mount,
or external resource URL. The example uses a small SDK host in [lab.ts](lab.ts).
See the [compatibility report](../../docs/review-compatibility.md) for
reproduction steps and the exact checks.

## Dependencies and notices

The example has its own private package and pnpm workspace. Its lockfile
pins tarball integrity and is independent of the repository lock. Install
with `--frozen-lockfile --ignore-scripts --prod` in this directory.

- Hono 5.0.6, `@hono/node-server` 2.2.0 and Express 5.2.1 use the MIT license.
- `@vue/runtime-dom`, `@vue/runtime-core`, `@vue/reactivity` and
  `@vue/shared` 3.5.30 use the MIT license. The client uses render functions
  without a template compiler.
- Other installed JavaScript dependencies use MIT, ISC or BSD-3-Clause.
  The ISC packages are `inherits`, `once`, `setprototypeof` and `wrappy`.
  `qs` uses BSD-3-Clause.
- The [Nix expression](../../nix/review-compat.nix) uses the Go toolchain
  from the repository's Nixpkgs pin. The Go executable includes the runtime
  and standard library under the Go BSD-3-Clause license. There are no
  additional Go modules. The build targets Linux ARM64 without cgo.
- The repository's esbuild is a build tool. [build.mjs](build.mjs) uses
  its input graph to include the license text for each bundled JavaScript
  dependency, together with the Go license, in `dist/licenses.txt` inside
  the test artifact. The build rejects unreviewed licenses and JS package
  resolutions outside this nested install.

Keep the test private. The review host, browser SDK and Node base image
retain their existing [third-party obligations](../../THIRD_PARTY.md).
