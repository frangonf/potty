# Stream verified startup packs

The trusted site installer accepts `--segments`. Use it when early Linux
reads and later framework imports can overlap on a bandwidth-limited
connection. It adds requests and increases the installer output. Keep
ordinary range hosting enabled for all other disk reads and for recovery.

| Installer options               | Runtime files                                                |
| ------------------------------- | ------------------------------------------------------------ |
| No pack option                  | Existing verified EROFS ranges                               |
| `--pack`                        | One [startup pack](review-warm.md) per profiled image        |
| `--segments`                    | Independently verified parts for profiles in first-use order |
| `--optimize` with either layout | Dense Brotli sidecars for WASM and pack files                |

`--segments` implies `--pack`. The [hybrid Node disk](review-node.md)
uses its own first-use order for the same 294 ranges. With `--pack` or
`--optimize` alone it keeps one file in disk order for better compression.
Deployment still requires the [source and notice review](../THIRD_PARTY.md).

## Reproduce

Use the [development shell](development.md) with the locked workspace,
the separate [Django example dependencies](review-django.md) and current
Chromium. Set `CHROME` if needed. Build the SDK before installing the site.

```sh
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
export POTTY_FASTAPI_BASE="$(nix-build --no-out-link nix/review-python.nix)"
export POTTY_REVIEW_DJANGO="$(nix-build --no-out-link nix/review-django.nix)"
pnpm build:sdk
node --test testbench/review-segments.test.ts testbench/review-warm.test.ts
node packaging/review-site.mjs --demo --django --segments
node packaging/review-server.mjs
```

Select **Clay Club** in the local gallery. After **Start review**, the
display should show three workshops and nine free seats from Django,
SQLite and Rust. Stop the review and try **Field notes · FastAPI + SQLite**.
Pass `--pack` in place of `--segments` to build the single-pack control.
For a configured host, the same switch works alongside `--host`,
`--preview` and `--fastapi`. Never deploy a demo directory.

The loopback TLS suites can also check browser delivery through real
Nginx. Both the ordinary branch Node image and the hybrid disk have
segmented profiles.

```sh
node testbench/review-static-server.ts --segments --optimize
node testbench/review-nginx-private.ts --segments
```

## How verification works

The installer partitions the ordered prefetch list between existing
range boundaries. Each URL is the SHA-256 of the decoded part followed
by `.pack` at the trusted site root. The optional `ReviewDisk.segments`
descriptor binds a kernel, image and memory budget. Each entry in
`parts` contains its URL, decoded byte count, SHA-256 and the number
of successive prefetch entries it covers. It replaces `template` for
that disk plan. The installer uses the same public SDK image and pack
builders as the single-pack path. Independent installers can use
`splitReviewWarm` from the [Node SDK](review-build-sdk.md#let-the-guest-start-reading-during-download).

There are at most 16 parts, 8 MiB per part and 64 MiB total. The SDK
checks that the partition covers the entire bounded profile exactly
once. Each request stays on the installation origin and omits credentials
and redirects. The worker verifies the full part and every constituent
range before releasing any read for that part. A guest can proceed
while later parts are downloading. No VM state, identity, application
bytes or writable layer enters a pack.

A matching first cache key selects ordinary digest-checked cache reads.
An incompatible runtime, failed download, exhausted 30-second pack
deadline or corrupt part falls back to verified ranges. Already verified
parts stay usable. Shutdown cancels outstanding transfers. A reset that
boots a new kernel cancels speculative work and gives the replacement
kernel fresh requests while preserving verified blocks.

## Python profiles

With `--segments` the installer can produce two plans for one Python
disk. The existing `fastapi` plan covers the 384 MiB Field notes example.
The [alternate profile](../packaging/review-django-profile.json)
uses the 512 MiB Django and Rust startup sequence. The host chooses
`fastapi512` for a 512 MiB Python project only when its disk URL, size
and digest match the installed Python image. The browser requests
one plan per launch. Other 512 MiB Python projects may need additional
ranges. The extra files consume storage on the static host.

Regenerate each profile independently from the real fixture with
the corresponding `POTTY_FASTAPI_BASE`. The trace records first-use
page numbers only. Check both pins before changing the profile file.
Guest scheduling can change request order slightly between traces.

```sh
mkdir -p .potty-dev
POTTY_FASTAPI_BASE="$(nix-build --no-out-link nix/branch.nix --argstr backend fastapi)" \
  node testbench/review-segments-profile.ts > .potty-dev/django-branch.json
POTTY_FASTAPI_BASE="$(nix-build --no-out-link nix/review-python.nix)" \
  node testbench/review-segments-profile.ts > .potty-dev/django-optimized.json
```

## Local observations

One exploratory comparison on a shared Linux x64 host used Chromium
161.0.8219.4 and the optimized Python disk. Fresh browser processes used a
shared 50 Mbps response-body budget and 20 ms delay per streamed
response. These are individual observations with variable CPU load.
The stopwatch starts at **Start review** and ends after the third
visible item and two animation frames. The byte counts cover disk
transfers alone. The comparison excludes navigation, application artifact
transfer and reviewer time before approval.

| Workload                 | Single-pack site | Segmented site | Disk bytes before | Disk bytes after |
| ------------------------ | ---------------: | -------------: | ----------------: | ---------------: |
| FastAPI, 384 MiB         |          16.84 s |        15.71 s |        16,110,998 |       16,120,222 |
| Django and Rust, 512 MiB |          15.93 s |        11.56 s |        23,105,536 |       12,640,943 |

The Django control used verified ranges because the original pack
matched only 384 MiB. Its improvement combines a better read profile
and earlier release of verified data. FastAPI transferred slightly more
data and reached file staging earlier. Both workloads still spent much
of their launch time in the guest interpreter. These observations do
not establish a performance guarantee.
