# Preview a CI build in a browser guest

This private experiment runs a branch's compiled server and SQLite data in
an offline [Unkernel](https://github.com/pithings/unkernel) Linux guest. The
app opens in its own tab. The Potty tab shows the server log and a shell, and
can reset the data. No staging server runs.

CI does the building. The tab never installs packages, bundles files or runs
a development server.

## Try it locally

Use the [development shell](../../docs/development.md#toolchain) with locked
dependencies and a Chromium browser with WebAssembly JSPI. Run these commands
from the repository root.

```sh
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
pnpm demo:branch
```

1. Open the printed address and choose **Start**. The sample app opens in a
   new tab and lists three notes once the server is ready.
2. Add a note. **Server log** in the Potty tab prints `Added a note`.
3. Choose **Reset data**. The preview reloads with the three original notes.
   A reset ends the shell and opens a new one.
4. Choose **Stop** to discard the guest. Press Ctrl+C to stop the local server.

## Measure a cold start

After exporting `POTTY_BRANCH_BASE`, run `pnpm bench:branch-startup`. For
more samples on the same build run `node testbench/branch-startup.ts`
again. Each run uses a new Chromium profile and two fresh loopback origins.

Both origins share a 50 Mbit/s response budget. Each response waits 20 ms
before sending data. The report counts encoded body bytes from page load
through the third visible seed note, including worker requests. It excludes
headers and connection setup. The timer starts at the Start click. It gives
the host's server-ready time (rounded to 100 ms) and time to the third note.
The 10 s target is advisory. CI checks the data loads and reports the
timings, which also depend on the machine and browser.

## Package another app

`build.mjs` stands in for a CI job. Any tool can write the same directory:

```text
app.json   server command, port and backend paths
dist/      compiled static files
server/    compiled server files and seed data
```

```json
{
  "argv": ["/usr/local/bin/node", "server.mjs"],
  "port": 3000,
  "backend": ["/api"]
}
```

The server starts in the unpacked `server/` directory with `PORT` set. It must
listen on guest loopback. Native modules need ARM64 Linux builds. Build the
SDK with `pnpm build:sdk`, then package the directory:

```sh
node packaging/branch.mjs <CI_OUTPUT>
```

The command writes two static sites. `dist/branch/host/` holds the Potty page,
the guest image and the server bundle. `dist/branch/preview/` holds the
branch's static files and the pages that connect it to Potty.

| Host both sites with                                                     | Reason                                                    |
| ------------------------------------------------------------------------ | --------------------------------------------------------- |
| Different origins, and a separate preview origin per branch              | Browsers keep storage per origin                          |
| Each origin in the other site's `potty-host` or `potty-preview` meta tag | The two tabs accept messages only from that origin        |
| The headers in `preview/_headers`                                        | They block requests to other origins                      |
| Range requests and an ETag for `base.<digest>.erofs`                     | The guest reads parts of the image on demand              |
| A refusal for `Service-Worker: script` requests outside `/__potty/`      | A branch's own service worker would replace the preview's |

[The local server](../../packaging/branch-server.mjs) implements these rules.
On the Potty origin it also serves prebuilt Brotli variants of the host
script, worker and WebAssembly modules to browsers offering `br`. Serve
the original URLs and media types with `Vary: Accept-Encoding`, a distinct
ETag and `Content-Encoding: br` on compressed responses. Keep the originals
for other clients and range requests. Never compress the EROFS ranges.

Keep `dist/branch/inputs.json` outside both sites. It records file sizes and
SHA-256 digests for the host modules, disk image and server archive, compressed
module sizes and the Node closure from the Nix build. A custom base without
`node-closure.txt` reports a missing inventory as `null`. The list helps
trace the build. Notices and corresponding sources still need review.
Review [distribution requirements](../../THIRD_PARTY.md#branch-preview-example)
before hosting a build.

## How a request reaches the guest

The preview's static host serves `dist/`. A service worker on the preview
origin intercepts only the `backend` paths. It passes each request to the
preview's top page, which holds a message port to the guest worker in the
Potty tab. The worker checks the request and calls the server on guest
loopback. The page chooses a path. The host and port are fixed.

After the server first answers, Potty saves the guest in memory. A reset
cancels active and queued requests before restoring that copy. Requests
that reach the guest during the restore fail. The preview then reloads.

## Measurements

Chromium 161 on one Linux x64 machine, with 1 guest CPU and 384 MiB. Times
run from the click on **Start** or **Reset data**. Ranges cover five runs of
`pnpm bench:branch` during development.

| Measure                                                 | Result                                     | Target                |
| ------------------------------------------------------- | ------------------------------------------ | --------------------- |
| Compiled page visible, loopback                         | 0.13 to 0.14 s                             |                       |
| First API data on the page, loopback                    | 3.4 to 3.5 s                               | 5 to 10 s             |
| Server ready, first start at 50 Mbit/s                  | 14.9 s                                     | 5 to 10 s, **missed** |
| Server ready, second start in the same tab at 50 Mbit/s | 7.1 s                                      | 5 to 10 s             |
| Data reset                                              | 75 to 96 ms                                | under 1 s             |
| API latency, 200 sequential requests                    | p50 9 ms, p95 23 to 28 ms, p99 46 to 53 ms | p95 under 50 ms       |
| Guest memory in use after the test                      | 37 to 39 MiB of 367                        | under 384 MiB         |

The original 50 Mbit/s measurements above were single runs before host
compression. The sample branch adds a 17 KB server bundle and 70 KB of
compressed static files.

### Host compression comparison

On 2026-12-29, three pairs of fresh Chromium 161.0.8219.4 profiles loaded
the same package on Linux x64. Each pair used the original files first,
then enabled the host's Brotli variants. The benchmark above counts bytes
through the first visible data and simulates 50 Mbit/s with 20 ms of delay.

| Host response | Image MiB | WebAssembly MiB | Other MiB | Total MiB | First data (seconds) |
| ------------- | --------- | --------------- | --------- | --------- | -------------------- |
| Original      | 48.75     | 13.56           | 2.34      | 64.65     | 22.56, 21.88, 20.70  |
| Brotli        | 48.75     | 4.67            | 0.73      | 54.15     | 19.32, 19.31, 18.65  |

The transfer fell by 10.50 MiB (16%). The shared machine was under heavy
load. Both variants missed the 10 s target and these times do not predict
an idle machine's startup time. The image still accounts for 90% of the
compressed transfer. Trials with smaller read-ahead windows saved image
bytes without a consistent startup improvement. Keep the existing disk
reader until the next image experiment.

## Scope and limits

- **Isolation.** The preview cannot read Potty's storage, reach its window or
  request files from its origin. The guest has only a loopback interface.
  The content policy does not cover links that leave the page or WebRTC, so
  a branch could still send out data typed into its own preview.
- **Cookies.** Browsers drop `Set-Cookie` from responses built by a service
  worker. Apps with cookie sessions will not stay signed in.
- **HTTP only.** WebSockets do not reach the guest. Each upload is limited to
  8 MiB. Outstanding requests share a 32 MiB body budget. Sixteen requests
  run at once and up to 256 wait. Uploads and queue waits have a one-minute
  limit. A minute without response headers, a pull or a body chunk also
  ends the request. Longer streams are untested.
- **One tab.** One preview tab per origin can connect. Closing or stopping the
  Potty tab ends the server and its data. You can start again with the
  disconnected preview tab still open.
- **Browsers.** Only Chromium is tested.

## Verify

Install the Playwright browser if needed.

```sh
pnpm exec playwright-core install --only-shell chromium
pnpm bench:branch
```

The test uses the sample through both tabs. It checks redirects, binary
bodies, upload limits, streaming, cancellation, a queued write during reset,
restarts, a stopped service worker, a closed Potty tab and a modified bundle. It
also tries to leave the preview origin. Network access stays on loopback.
