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

## Measurements

On 2026-12-29, three fresh Chromium 161.0.8219.4 profiles loaded
`base.42175b9bc96eee3c.erofs` on a shared Linux x64 host with one guest
CPU and 384 MiB. Both origins shared a simulated 50 Mbit/s link with a
20 ms delay per response.

| Cold start | Server ready | Three notes visible | Within 10 s |
| ---------- | ------------ | ------------------- | ----------- |
| 1          | 19.3 s       | 19.789 s            | No          |
| 2          | 18.1 s       | 18.693 s            | No          |
| 3          | 15.9 s       | 16.555 s            | No          |

Each run transferred 27.41 MiB of response bodies, including 22.02 MiB of
the 110.61 MiB image. An earlier unprofiled run needed 48.75 MiB of the
same image. Host load varied between runs. Emulated Python imports remain
expensive even with the image in memory. All three starts missed the target.

Two loopback browser checks exercised the complete fixture. Each measured
200 sequential API requests. Both guests reported 52 MiB in use out of
367 MiB.

| Run | Compiled page | First data | Guest restores   | API p50 | API p95 |
| --- | ------------- | ---------- | ---------------- | ------- | ------- |
| 1   | 224 ms        | 21.688 s   | 141, 143, 103 ms | 22.2 ms | 27.7 ms |
| 2   | 194 ms        | 16.299 s   | 131, 136, 102 ms | 26.9 ms | 32.8 ms |

After [normalizing Nix file copies](README.md#refresh-the-startup-profile),
the Python image grew to 117.47 MiB. A fresh run on
`base.c517c103fc49eebf.erofs` needed 23.62 MiB of that image and 29.01 MiB
overall. The three notes appeared after 15.512 s. This missed the 10 s
target again. One and four compressor workers produced identical images
and the same set of 239 planned reads. Adjacent reads can change order
between traces.

## Separate guest imports from transfer

With `POTTY_FASTAPI_BASE` set, run `node testbench/branch-imports.ts`.
CI runs the same check after the browser measurement. It verifies the
disk size and digest, reads the image into memory and boots a fresh
offline guest with one CPU and 384 MiB. The guest imports the fixture's
modules in order and configures one route and an in-memory SQLite
database. No app bundle, host mount or network service is involved.

On 2026-12-29, three new processes on the same shared Linux host measured
the pinned `c517c103fc49eebf` image. Times are milliseconds.

| Run | Kernel creation | Python process | Standard library | FastAPI | Uvicorn | Setup |
| --- | --------------: | -------------: | ---------------: | ------: | ------: | ----: |
| 1   |              69 |          12800 |             1693 |    8368 |     870 |   444 |
| 2   |              65 |          12974 |             1819 |    8382 |     898 |   418 |
| 3   |              64 |          12913 |             1725 |    8372 |     883 |   458 |

The host times creation and the entire Python command. The last four
columns use the guest's monotonic clock inside that command. Interpreter
startup, exit and the bytecode file check fall outside those four intervals.
All 379 modules reporting a cache path had a file there. This check does
not establish which files Python actually loaded.

FastAPI imports took about 8.4 s each time. The Python process alone took
longer than the browser's 10 s target even with the whole disk in memory.
Keep the fixture private. Recheck import costs on the next kernel or
Python update before spending more time on range scheduling.

## Refresh the startup profile

Only profile a reviewed Nix build. The trace starts an offline guest
with no server archive. It imports the Python modules, sets up an in-memory
SQLite connection and configures Uvicorn without starting a server.
The profile records aligned disk reads, merging gaps of up to 32 KiB within
each 512 KiB block to fit the 256-request limit.

```sh
mkdir -p dist
node packaging/branch-profile.mjs --fastapi > dist/branch-fastapi-profile.json
pnpm exec prettier --parser json < dist/branch-fastapi-profile.json > packaging/branch-fastapi-profile.json
```

Review the digest and ranges, then package and rerun both browser checks.
Only `/usr/local/bin/python3` on the exact image gets these hints. A different
image keeps the default reader.
