# Optional Node startup pack

Use this private experiment on a trusted static host that serves precompressed
Brotli assets and exact EROFS byte ranges. The ordinary Node image stays the
default. Select the alternate image in the **trusted site build**. A PR has
no control over the disk, startup profile or compression settings.

The [Nix recipe](../nix/review-node.nix) repacks the pinned ARM64
[branch image](../nix/branch.nix). It keeps the Node executable and selected
shared libraries uncompressed on disk. This lets the installer compress the
pages read at startup together and shifts that decompression to the browser.
Other files use Zstd level 9 with 16 KiB physical clusters. The recipe
re-extracts the result and compares file contents, symlink targets, ownership,
permissions, modification times and link counts. Node 26.15.1, SQLite, ICU
and the rest of the guest closure stay intact.

## Build and verify

Start in a trusted checkout on Linux x64 with the [development shell](development.md)
and frozen workspace dependencies. Keep output under a new private directory.
The site command below uses the ordinary 384 MiB Node manifest. Add
`--vite` for the 512 MiB Field notes fixture with an optional development mode.

```sh
mkdir -p .potty-dev
work="$(mktemp -d "$PWD/.potty-dev/node-review-XXXXXX")"
POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/review-node.nix)"
export POTTY_BRANCH_BASE
nix-build --check --no-out-link nix/review-node.nix
node --test testbench/review-images.test.ts testbench/review-node.test.ts
node testbench/review-node.ts

pnpm build:sdk
node packaging/review-site.mjs --demo --optimize --segments --out "$work/dist/review"
node testbench/review-node.ts --host "$work/dist/review/host" > "$work/installed.json"
bench="$PWD/testbench/review-startup.ts"
(cd "$work" && node "$bench" --trials 3 --concurrent) > "$work/startup.json"
(cd "$work" && node "$bench" --trials 3 --concurrent --prepared) > "$work/prepared.json"
```

For a local demo with the same startup order and [public file reuse](review-layer.md)
enabled, run `pnpm demo:review:fast`. This replaces the marked demo
installation in `dist/review`.

The [guest probe](../testbench/review-node.ts) exercises two fresh,
offline browser-kernel instances at 384 and 512 MiB. It serves the real
installed bytes through an in-process fetch substitute and checks Hono,
the SQLite seed, and date formatting in eight locales. A third run gives
a 384 MiB guest a 512 MiB template and requires normal verified range
reads. The `restored` field denotes verified disk prefetch. Each guest boots
its own kernel, with fresh identity and no externally supplied guest memory.

## Trace the startup order

The `--profile` command traces 4 KiB reads through the first checked
SQLite response of the repository's synthetic 512 MiB fixture in normal
review mode. The [profile](../packaging/review-node-profile.json) groups
only adjacent pages in disk order, within the SDK limits of 512 runs,
512 KiB per run and 64 MiB total. It contains no application bytes.
A changed workload or kernel can touch different pages. Review any
differences and the resulting pack digest before updating a pin. Use the
same development shell and private directory as above.

```sh
node testbench/review-node.ts --profile > "$work/profile.json"
node testbench/review-node.ts --order > "$work/order.json"
```

Compare these candidates with the approved profile and
[first-use order](../packaging/review-node-order.json). Guest scheduling
can change the order slightly. The `--order` command ranks each existing
range by the first access to any of its pages. Untouched ranges come last.
The installer checks the disk size, image SHA-256, SHA-256 of the compact
JSON range list and an exact permutation of its indices. The order cannot
add pages. Newly touched pages use ordinary checked range reads. For
example, a fresh trace after service log changes included one additional
4 KiB page. The installed base profile still has 294 ranges.

## Hosting and fallback

- `--optimize` includes the startup pack and precompresses the pack and
  WASM files with Brotli quality 11 and a 24-bit window. Keep each original
  and its `.br` sibling. Serve the sibling at the original URL when the client
  accepts Brotli, with `Content-Encoding: br` and `Vary: Accept-Encoding`.
  Preserve the original media type. Leave `.erofs` unencoded with exact
  `206` responses and `Content-Range`.
- Add [`--segments`](review-segments.md) to enable the first-use layout.
  The operator passes the reordered profile to the public SDK packer.
  Each part is verified before use. Linux can start while later Node
  imports download. Omitting `--segments` preserves the original
  single-file layout and digest. Compare both options on the target link
  since extra requests and reduced compression can outweigh the overlap.
- The browser verifies the decoded pack length and SHA-256 and checks
  every slice before use. A missing, corrupt or incompatible pack falls
  back to individually verified ranges **on this same disk**. The first
  request to a newly touched page can still require the full disk host.
- The full disk is **183,816,192 bytes**, compared with 72,876,032 bytes
  for the ordinary image. The decoded pack is 60,039,168 bytes. Allow
  temporary decoding and verification buffers and cache space. Serving
  this variant without Brotli can increase transfer substantially. To
  return to the ordinary disk, unset `POTTY_BRANCH_BASE` and rebuild in a
  fresh output directory without `--optimize`.

## Local comparison

Three interleaved runs per image used fresh Chromium 161.0.8219.4 processes
on Linux x64, the same synthetic 512 MiB Field notes PR, public layers,
and the [startup harness](review-performance.md) with 50 Mbps aggregate
payload shaping and a 20 ms response delay. Both sites used the same
quality-11 WASM assets. The control used the ordinary sparse image with
no pack. These were isolated experiment sites created before integration
of the installer flag. The command above checks a newly installed site
and may produce different results.

| Median or fixed payload           | Ordinary sparse Node | Optional pack |
| --------------------------------- | -------------------: | ------------: |
| Click to visible SQLite data      |             8,876 ms |      7,760 ms |
| Navigation to visible data        |             9,251 ms |      8,137 ms |
| Cold transfer including page load |         34,095,639 B |  24,407,511 B |
| Repeat click with cached runtime  |             3,613 ms |      3,480 ms |
| Next PR click                     |             3,563 ms |      3,497 ms |
| Cold API p95                      |              48.8 ms |         56 ms |
| Browser RSS at readiness          |              949 MiB |       917 MiB |

The optional click samples were 7,710, 7,778 and 7,760 ms. Page navigation
and CI preparation are excluded from that interval. Peak decoding memory
was not measured. The sample size is small. The sub-eight-second result
does not extend to navigation, slower links, other apps or other browsers.

## Provenance and notices

Keep these builds private. Collect the [ordinary runtime source kits](review-sources.md)
for Alpine, Linux, Unkernel and the exact Node closure. The repack adds
no new guest packages. Retain the kit notices and licensing review,
`devenv.lock`, both Nix recipes, `node-closure.txt`, the profile, order, site
installer, `installed.json` and the [project notices](../THIRD_PARTY.md)
outside the served tree. Compare the inherited closure directly.

```sh
original="$(nix-build --no-out-link nix/branch.nix)"
cmp "$original/node-closure.txt" "$POTTY_BRANCH_BASE/node-closure.txt"
sha256sum "$original/base.erofs" "$POTTY_BRANCH_BASE/base.erofs"
```

The `--host` check compares the entire installed image against the profile,
recreates the range plan and startup layout, then verifies each original and
decoded sidecar for every part, Unkernel and Ghostty. It emits their hashes
and sizes. It does not check the live web server's content negotiation.
The ordinary and [derived image](review-derived-sources.md) collectors
target their own exact pins. Keep separate records for this variant.

| Input                                        | SHA-256                                                            |
| -------------------------------------------- | ------------------------------------------------------------------ |
| Original disk                                | `c280d8319fc6493391fe24746dd068c1efba97c24e240d3c22381762e4187ff3` |
| Optional disk                                | `390966a9200f78c14261eb22bf6ca664d0c962487b98c866dbaff8aaa55f8aee` |
| Single decoded pack of 294 ranges            | `235730f0148d4cde2a6d4027eadfd3accd65bc29d54078f5b6819cac7c6b65a6` |
| Single 19,000,256-byte Brotli representation | `355d62f536bb17ec01d3c87e9928db2e89a4735612ea0c5637e380caedaf2ccc` |

## Single-pack installation check

With the installer at `865ca16`, the 384 MiB demo, and the optional disk,
the site build took 163 seconds on the same host. The independent installed
file check reproduced the compressed digest above. The
[Nginx deployment test](review-nginx.md) also passed with
`POTTY_BRANCH_BASE` set to the alternate image and `--optimize`. Three
fresh Chromium trials per mode using the updated Field notes demo at
50 Mbps with 20 ms delay gave these medians.

| Measure                           | Start normally | Prepare Linux first |
| --------------------------------- | -------------: | ------------------: |
| Cold transfer                     |   24,188,390 B |        24,528,358 B |
| Cold preparation                  |              — |            7,305 ms |
| Cold click to visible SQLite data |       7,794 ms |              798 ms |
| Navigation to visible SQLite data |       8,135 ms |            8,472 ms |
| Cached preparation                |              — |            2,800 ms |
| Cached click                      |       3,546 ms |              781 ms |
| Another PR click                  |       3,613 ms |              781 ms |
| Reset to seed data                |         198 ms |              180 ms |
| Fork click                        |       3,413 ms |              847 ms |
| API p95                           |        51.3 ms |             53.3 ms |

The ordinary cold samples were 7,775, 7,845 and 7,794 ms from click.
There were no additional range reads before first useful data in those
three starts. Prepared runs used 339,968 additional bytes of ranges.
The preparation interval precedes the click and is part of the navigation
time. The benchmark prepares a new interpreter for a prepared fork.

## Segmented installation check

The commands above built the 384 MiB demo with `--optimize --segments`
on Linux x64. The installed-file check verified 13 parts, totaling
60,039,168 decoded bytes and 19,802,755 bytes after Brotli. A separate
TLS test with `node testbench/review-static-server.ts --segments`
verified the hybrid image on Nginx with ordinary Brotli sidecars.

Three fresh Chromium 161.0.8219.4 trials per mode on 2026-12-31 used
50 Mbps aggregate payload shaping and 20 ms delay per streamed response.
The [startup harness](review-performance.md) waits for visible SQLite
data in the isolated display. The table shows medians and fixed transfer
sizes. Cold transfer includes navigation, host scripts and the review
artifact. Preparation runs only on explicit request.

| Measure                           | Start normally | Prepare Linux first |
| --------------------------------- | -------------: | ------------------: |
| Cold transfer                     |   25,033,507 B |        25,340,707 B |
| Cold preparation                  |              — |            6,803 ms |
| Cold click to visible SQLite data |       7,044 ms |              819 ms |
| Navigation to visible SQLite data |       7,410 ms |            7,967 ms |
| Cached preparation                |              — |            2,796 ms |
| Cached click                      |       3,547 ms |              800 ms |
| Another PR click                  |       3,613 ms |              817 ms |
| Reset to seed data                |         213 ms |              214 ms |
| Fork click                        |       3,547 ms |              864 ms |
| API p95                           |        52.1 ms |             53.5 ms |

Ordinary cold clicks took 7,044, 6,979 and 7,079 ms. They fetched
32,768 bytes of additional ranges. Prepared starts fetched 339,968
additional bytes. All repeated launches transferred zero kernel, pack
and disk bytes. The cached guest still boots Linux, starts Node and
executes the application. Explicit preparation shifts most of this
work before approval to run the project. Each prepared fork and other
PR took about 2.8 seconds of preparation before the click.

The earlier single-pack measurements used a different build. To compare
layouts on a particular host, repeat the commands in another new private
directory, dropping only `--segments`. These small local samples give no
guarantee for other devices, workloads or networks.
