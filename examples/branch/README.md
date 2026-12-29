# Preview a CI build in a browser guest

This private experiment runs a branch's compiled server and SQLite data in
an offline [Unkernel](https://github.com/pithings/unkernel) Linux guest. The
app opens in its own tab. The Potty tab shows the server log and a shell, and
can reset the data. No staging server runs.

CI does the building. The tab never installs packages, bundles files or runs
a development server.

The default fixture uses Hono on Node.js. The [FastAPI fixture](fastapi.md)
uses the same compiled React page, SQLite seed and two-origin bridge with
a separate ARM64 Python image.

For a separate local experiment, [share the Node example over Iroh](PAIRED.md).
The ordinary preview needs no relay or pairing.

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

## Compare two Field notes builds

Use the same pinned `POTTY_BRANCH_BASE` and Chromium installation.

```sh
pnpm build:sdk
node testbench/branch-comparison.ts
```

Open `dist/branch-comparison.html` offline. The script-free report shows
the first difference between the base and a synthetic PR. Both save a
199-character note. At 200 characters the PR returns HTTP 400 because its
server rejects the exact limit. Resetting the base leaves the PR running
with its fourth note intact.

The test builds the variant in temporary storage from one fixed validation
edit. Each offline guest gets a fresh Chromium context and its own pair of
loopback origins. The test checks the submitted bytes, visible notes and
fresh SQLite reads. Compare the compiled server hashes across runs. Archive
hashes identify each run's exact bytes and can vary with file timestamps.
This fixture accepts no PR inputs and saves no guest snapshots.

## Measure a cold start

After exporting `POTTY_BRANCH_BASE`, run `pnpm bench:branch-startup`. For
more samples on the same build run `node testbench/branch-startup.ts`
again. Each run uses a new Chromium profile and two fresh loopback origins.

Both origins share a 50 Mbit/s response budget. Each response waits 20 ms
before sending data. The report counts encoded body bytes from page load
through the third visible seed note, including worker requests. It excludes
headers and connection setup. The timer starts at the Start click. It gives
the host's server-ready time (rounded to 100 ms) and time to the third note.
The 10 s target is advisory. Each run reports the image digest, profile
and planned read size. CI adds `--require-profile` for both pinned images
so a changed image cannot silently drop the optimization. A custom build
can still use the demand reader and will report `fallback`. The timing
also depends on the machine and browser.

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

The [Nix build](../../nix/branch.nix) uses Zstandard inside EROFS. After
**Start**, the worker prefetches up to four ranges in parallel while Linux
boots. Each hint must fit in one 512 KiB cache block. Ranges may touch
but cannot overlap. The app shares the same read-only disk, range checks
and cached blocks with later reads and resets. Serve the same file for `?kwb=<number>` URLs.
The [Node profile](../../packaging/branch-profile.json) applies only to
`/usr/local/bin/node`. The [Python profile](../../packaging/branch-fastapi-profile.json)
applies only to `/usr/local/bin/python3`. Both require an exact image
SHA-256 match at packaging time. Other commands and images keep Unkernel's
default reader.

Keep `dist/branch/inputs.json` outside both sites. It records file sizes and
SHA-256 digests for the host modules, disk image and server archive, compressed
module sizes, planned image reads (`image.prefetchBytes`, zero for an
unmatched build) and the Node closure from Nix. A custom base without
`node-closure.txt` reports a missing inventory as `null`. The list helps
trace the build. Notices and corresponding sources still need review.
Review [distribution requirements](../../THIRD_PARTY.md#branch-preview-example)
before hosting a build.

### Refresh the startup profile

Generate the checked-in profiles on Linux x64, matching CI. Nix can hard-link
identical files when optimizing its store. Preserving those links made the
guest layout depend on the builder. The image now copies each Nix file
independently and uses fixed EROFS settings. Both profile checks still
require an exact SHA-256 match. If one fails, compare the reported image
digest and size before retracing.

After updating the pinned image or kernel, export `POTTY_BRANCH_BASE` as
above. Run this only on a reviewed Nix build. The trace runs a fixed Node
HTTP request and an in-memory SQLite query in an offline guest. It needs no
application bundle. Review the image digest and ranges before committing.

```sh
mkdir -p dist
node packaging/branch-profile.mjs > dist/branch-profile.json
pnpm exec prettier --parser json < dist/branch-profile.json > packaging/branch-profile.json
pnpm bench:branch
node testbench/branch-startup.ts
```

## How a request reaches the guest

The preview's static host serves `dist/`. A service worker on the preview
origin intercepts only the `backend` paths. The top page holds a Web
Lock for this preview and a message port to the guest worker. It forwards
only requests from the current app frame. Opening the static page in
another tab gives it no API connection. The guest worker checks each
request and calls a fixed host and port on guest loopback.

After the server first answers, Potty saves the guest in memory. Reset
revokes the old ports and cancels active and queued requests before
restoring that copy. Even an upload delivered late to the old port fails.
The new app frame gets a fresh connection after the restore. A reset
starts the preview at the root of the app.

## Measurements

Chromium 161 on one Linux x64 machine, with 1 guest CPU and 384 MiB.
Startup times run from the click on **Start**. Ranges cover five runs
of `pnpm bench:branch` during development.

**Reset data** reports the guest restore and port renewal time
(`resetMs`). It excludes reopening terminals and waiting for the page
to show the seed notes. The smoke test also measures from the automated
click through all three visible seed notes (`resetToSeedMs`). It records
the first reset under load and the last reset while idle. The middle
reset deliberately delays the page refresh to check stale requests.

| Measure                                                 | Result                                     | Target                |
| ------------------------------------------------------- | ------------------------------------------ | --------------------- |
| Compiled page visible, loopback                         | 0.13 to 0.14 s                             |                       |
| First API data on the page, loopback                    | 3.4 to 3.5 s                               | 5 to 10 s             |
| Server ready, first start at 50 Mbit/s                  | 14.9 s                                     | 5 to 10 s, **missed** |
| Server ready, second start in the same tab at 50 Mbit/s | 7.1 s                                      | 5 to 10 s             |
| Guest restore                                           | 75 to 96 ms                                | under 1 s             |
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
bytes without a consistent startup improvement.

### Guest image comparison

On 2026-12-29, six pairs of fresh Chromium 161.0.8219.4 profiles ran the
[cold-start benchmark](#measure-a-cold-start) on one shared Linux x64 host.
Each pair used `8046747` first and the profiled build
(`base.475153bccff8f4a1.erofs`) second. Both builds used
the same Brotli settings, ARM64 Node 26.15.1 closure, Unkernel version,
one guest CPU and 384 MiB. The server archive and preview site matched
byte for byte.

| Image                   | Image MiB | Total MiB | First data in run order (ms)               |
| ----------------------- | --------- | --------- | ------------------------------------------ |
| LZ4                     | 48.75     | 54.15     | 13991, 13994, 13986, 13985, timeout, 13991 |
| Zstandard with prefetch | 27.31     | 32.71     | 7960, 7950, 7956, 7953, 7954, 7959         |

The original 93.63 MiB image needed 33.05 MiB of distinct disk blocks in
an offline trace. The 69.48 MiB Zstandard image needed 27.06 MiB. With
4 KiB blocks and a startup profile, total transfer fell **39.6%**. All
six revised runs met the 10 s target. In pair five the original timed out
waiting for visible data after 60 s. The cause is unknown. That run
produced no transfer count. Pair six repeated both tests.

On loopback the profiled build showed data in 3.96 s. Three guest restores took
93 to 106 ms and API p95 was 27.6 ms over 200 requests. These results
cover this fixture and link simulation. The benchmark excludes headers
and does not capture the cost of many small requests on a real network.
The pinned EROFS tool labels its Zstandard compressor experimental.

Later, an ordinary preview took **11.19 s** with the same 32.71 MiB
transfer after sharing the tab and digest helpers with the paired lab.
Three more pairs compared the profiled build before and after that
refactor, again without a relay. At one-minute host load averages of
29 to 36 the earlier build took 12.250, 10.326 and 9.814 s. The later
build took 9.213, 9.771 and 9.793 s. All six transferred 32.71 MiB.
Timings on this shared machine vary enough to miss the advisory target.

After normalizing the Nix file copies, single-worker and four-worker builds
produced identical images. A fresh run on `base.c280d8319fc64933.erofs`
transferred 32.72 MiB and showed data after 7.959 s under the same link
simulation. The 156 planned reads cover 28,635,136 bytes.

## Scope and limits

- **Isolation.** The preview cannot read Potty's storage, reach its window or
  request files from its origin. The guest has only a loopback interface.
  The content policy does not cover links that leave the page or WebRTC, so
  a branch could still send out data typed into its own preview.
- **Cookies.** Cookie sessions are unsupported. In the Chromium test the
  guest received no browser cookies and its `Set-Cookie` responses stored
  none. Preview scripts can still access ordinary cookies on their host,
  even across ports. Reset restores the guest and leaves browser cookies
  intact. Use a disposable profile for the local demo. Keep hosted previews
  on sites that share no cookie domain with Potty or other branches.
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
