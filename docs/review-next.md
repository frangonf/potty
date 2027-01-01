# Next.js in an offline browser guest

**Night shift** is a private compatibility fixture for Next.js 16.5.3 and
React 19.3.1. Choose Orion or the Moon and adjust a simulated exposure
sequence. A real production Pages Router server renders the page for
each request. React hydrates the controls in the isolated application
frame. All calculations use synthetic inputs.

The [project](../examples/review-next/app.json) uses the ordinary Node
26.15.1 ARM64 disk, 512 MiB of guest RAM and one offline service on guest
loopback port 4047. Next serves `/` and `/_next` assets. The required
`dist/index.html` is a fallback message. It cannot satisfy the server or
interaction checks.

## Reproduce

Use the repository's [pinned development shell](development.md) on Linux
x64 with the locked root dependencies. Prepare the public SDK packages
and the example's separate private workspace. This fixture requires the
Linux x64 GNU SWC binary on the build host. The nested lock pins it, and
the installation disables lifecycle scripts.

For the review gallery, run `pnpm demo:review:next` and select **Night shift**.
For the repeat build and automated browser checks, run `pnpm bench:review-next`.
The gallery adds the demo only with `--demo --next`. There is no Next.js
dependency in the SDK or the ordinary review build.

To generate a separate, single-review site, run the following commands.

```sh
pnpm build:sdk
pnpm --dir examples/review-next install --frozen-lockfile --ignore-scripts --prod
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
mkdir -p .potty-dev
work="$(mktemp -d "$PWD/.potty-dev/night-shift-XXXXXX")"
node packaging/review-next.mjs --out "$work/demo" --serve
```

Open the printed loopback address in Chromium and click **Start review**.
Wait for the guest to render **Orion Nebula**, then choose **Add exposure**.
The duration goes from 60 seconds to 90 seconds. Choose **The Moon** to load
a separate server-rendered page with 20 seconds selected. Stop the review,
then close the loopback server with Ctrl+C. The private site uses a
synthetic PR marked public within the local fixture, expiring after one
day. It uses no GitHub credentials, application server outside the guest
or production data. Keep the output private.

For an artifact alone, use a fresh destination. Install the matching
Playwright Chromium shell or set `CHROME` before running the browser test.

```sh
node packaging/review-next.mjs --out "$work/artifact"
sha256sum "$work/artifact/next.bin"
node testbench/review-next.ts
```

The [test](../testbench/review-next.ts) builds the application twice in
different temporary directories and compares the SHA-256 digests. It packs
the real Next.js standalone trace through the public
[`@potty/session/build` entry](review-build-sdk.md) and runs the normal
review workspace and preview transport. In Chromium it parses a second
request with `?target=moon` as inert HTML, checks the heading, duration,
Next build ID, `getServerSideProps` marker and guest architecture, then
tests an interactive update, full-page navigation, a second update, narrow
layout and disposal.

The measured build produced **23,844,894 bytes across 1,798 files**
including dependency notices. The review limits are 64 MiB and 4,096
files. Neither limit was changed. The test passed in headless Chromium
on Linux x64 and reported `linux arm64` from the guest. The 390-pixel
layout check uses a Chromium viewport. Other engines, physical phones,
large applications, the App Router, Server Actions, development mode,
hot replacement, streaming SSR, image optimization, native add-ons in
the guest and general Next.js compatibility remain unverified.

## Build and runtime boundaries

- The [builder](../packaging/review-next.mjs) accepts only the fixed
  [page](../examples/review-next/pages/index.jsx),
  [configuration](../examples/review-next/next.config.js), package manifest
  and hoisted frozen dependencies. Its offline `next build --webpack` uses
  one build worker, a fresh directory, a synthetic home and a minimal
  environment. Node's permission flags withhold network access. The build
  needs native SWC, worker threads and child processes, so Node prints
  permission warnings. Run this only on trusted inputs. These flags cannot
  sandbox arbitrary PR-controlled native code.
- The standalone directory and static chunks are staged as ordinary files.
  The builder rejects links and unexpected host binaries, omits source maps
  and compiler traces and normalizes temporary paths in two known generated
  configuration files. The app uses a non-hidden build directory and a
  fixed build ID for this fixture.
- Next generates preview credentials at build time. The builder checks
  both generated manifests agree, omits the duplicate file and removes the
  preview values from the other manifest. It rejects copies of those values
  elsewhere in the traced files. The [launcher](../examples/review-next/launch.cjs)
  initializes fresh preview values in the disposable guest filesystem on
  each process start. It binds only guest loopback and disables telemetry.
  There is no preview login, organizational credential, hosted service,
  external image, server snapshot or imported browser state.
- The client enables the exposure buttons only after hydration. The first
  server-rendered HTML can be visible before the browser has received all
  Next.js chunks.

## Dependency inventory

The [nested pnpm lock](../examples/review-next/pnpm-lock.yaml) records
the release versions and tarball integrity hashes. Each artifact carries
`project/dist/notices.txt` in its unpacked tree, with the package declarations,
available license texts and notices under `next/dist/compiled`.

| Packages in the trace or client build                                                                                                          | Declared license |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Next.js and @next/env 16.5.3, React and React DOM 19.3.1, scheduler 0.28.0, styled-jsx 5.1.6, client-only 0.0.1, nanoid 3.3.20, PostCSS 8.5.23 | MIT              |
| @swc/helpers 0.5.24 and baseline-browser-mapping 2.11.46                                                                                       | Apache-2.0       |
| caniuse-lite 1.0.30001835                                                                                                                      | CC-BY-4.0        |
| picocolors 1.1.1                                                                                                                               | ISC              |
| source-map-js 1.3.0                                                                                                                            | BSD-3-Clause     |

The Linux x64 build uses @next/swc-linux-x64-gnu 16.5.3 and installs
@next/safe-image-optimization and its GNU x64 binary at 0.0.5. They
declare MIT. Retain the package notices including the native image
optimizer's third-party notices for review. The guest contains no native
Next.js binaries. The client-only marker declares MIT without a separate
license file. Check its upstream React provenance, bundled modules,
transitive notices, attribution requirements and the
[ordinary runtime kits](review-sources.md) before considering any
distribution. This compatibility result grants no publication approval.
