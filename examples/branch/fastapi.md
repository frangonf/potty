# Try the FastAPI branch preview

This private fixture runs Python, FastAPI, Uvicorn and SQLite inside an
offline ARM64 Linux guest. It uses the [same compiled React page](src/app.tsx),
three seed notes and [preview bridge](README.md#how-a-request-reaches-the-guest)
as the Hono fixture. Use synthetic data only. The same
[isolation limits](README.md#scope-and-limits) apply.

## Run locally

Use the [development shell](../../docs/development.md#toolchain), the locked
pnpm dependencies and a Chromium build with WebAssembly JSPI. From the
repository root, build the image and serve the two sites on loopback.

```sh
export POTTY_FASTAPI_BASE="$(nix-build --no-out-link nix/branch.nix --argstr backend fastapi)"
pnpm build:sdk
node examples/branch/fastapi.mjs --serve
```

Open the printed address. The guest stays off until you choose **Start**.
The app opens on a separate origin while Python imports its modules.
After the three notes appear, check the footer for FastAPI, Python and
`linux aarch64`. Add a note, choose **Reset data** in the Potty tab and
check that only the original notes return. **Stop** discards the guest.
Press Ctrl+C to stop the two local sites.

[The Nix build](../../nix/branch.nix) uses the locked `aarch64-linux`
packages, including compiled dependencies. It assembles the Python module
path on the build host without running the ARM64 interpreter.
[The build script](fastapi.mjs) compiles React using esbuild and packages
only [notes.py](src/notes.py) and `seed.db` in the server archive.
[The manifest](app-fastapi.json) starts Python in the guest. Uvicorn listens
on guest loopback and answers HTTP requests through the bridge. No host
Python, pip installation, guest network interface beyond loopback or
external database is needed.

Keep `dist/branch-fastapi/inputs.json`, `python-closure.txt` and
`python-licenses.json` outside both served directories. The Node closure
field is `null` for this image. [Notice and source review](../../THIRD_PARTY.md#branch-preview-example)
is still required before sharing a build.

## Verify the fixture

With `POTTY_FASTAPI_BASE` set and the SDK and Playwright Chromium installed,
package without serving and run the same browser checks as the Node fixture.

```sh
node examples/branch/fastapi.mjs
node testbench/branch-smoke.ts --fastapi
node testbench/branch-startup.ts --fastapi
```

The smoke checks the actual ARM64 runtime, malformed writes, exact seed
contents on reset and restart, a queued write during reset, origin isolation,
stream cancellation, binary transfers, stopping a busy guest and rejection
of a modified archive. It allows up to a minute to start Python on a busy
machine. The separate [cold-start check](README.md#measure-a-cold-start)
keeps the same 10 s target and prints `withinBudget` for each run.
