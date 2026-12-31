# Vite startup reads

The [checked-in profile](../packaging/review-vite-profile.json) describes
a cold start of the [Vite development image](../nix/review-vite.nix). It
contains the image digest, size and ordered pairs of byte offsets and
lengths. It has no project data, guest memory or credentials.

The [profiler](../packaging/review-vite-profile.mjs) verifies the image and
kernel digests before booting a single-CPU, 512 MiB Linux guest. It stages
fixed synthetic files from memory, starts Node with in-memory SQLite and
the image's Vite launcher, and requests HTML, the Vite client and its
environment module, CSS, JSX and a proxied API result. It edits a JSX
component and checks that requesting the module again returns the change.
All HTTP requests use guest loopback. The guest has no network provider
or access to host paths. The profiler accepts no repository, service
commands, PR archive or saved state.

The profiler groups 4 KiB blocks into requests of at most 512 KiB. It
minimizes the request count and then the transferred bytes for that
count. For example, a short gap is worth including if it saves a
request. The earliest phase needing a block determines when to prefetch
its range. Offset order breaks ties so concurrent reads within a phase
can arrive in any order. The generator rejects a plan over 512 requests
or 64 MiB.

## Reproduce

Use the project toolchain, locked workspace dependencies and a trusted
checkout. Run from the repository root with a prebuilt Nix image.
Keep evaluation out of untrusted PR workflows.

```sh
export POTTY_VITE_BASE=$(nix-build --no-out-link nix/review-vite.nix)
node --test testbench/review-vite-profile.test.ts
node packaging/review-vite-profile.mjs --check --compare
```

The unit tests need no image. The check boots a guest and compares the
regenerated profile to the checked-in JSON. The comparison boots three
more guests with fresh readers. To refresh after reviewing a new pin,
update the expected SHA-256 and length in the profiler and tests. Generate
and inspect a candidate before replacing the file.

```sh
node packaging/review-vite-profile.mjs | pnpm exec prettier --parser json
```

Select the offsets only when both the digest and size match. Pass
`profile.ranges` to [buildDiskPlan](../packaging/review-disk.mjs). It
hashes all image segments, including those outside the trace. Unseen
blocks are still available on demand. A [startup pack](review-warm.md)
can combine the selected ranges into one transfer. Use the same memory
setting as the development guest. Generating the plan and pack from the
checked-in offsets runs no guest code.

## Cold reader results

One run of each mode with Node 26.15.1, the Vite 7.3.8 image
(78,938,112 bytes) and the [pinned kernel](../packages/protocol/src/files.ts)
produced the following results. A separate boot reproduced the saved
offsets exactly.

| Reader                | Image requests | Image body bytes |
| --------------------- | -------------: | ---------------: |
| On demand, no profile |            109 |       56,918,016 |
| Profiled ranges       |             98 |       44,609,536 |
| Profiled startup pack |              1 |       44,609,536 |

The profile reduced image transfer by 21.6% for this probe. Each run
uses the real guest and [disk reader](../packages/session/src/review-disk.ts)
with persistent caching disabled. An in-memory handler supplies exact
HTTP range replies. The pack run counts one load of the locally prepared
pack plus any extra on-demand reads. These counts exclude the kernel,
application, page assets, headers and transport overhead. They give no
browser startup or network latency measurement. Other applications can
touch different blocks. The JSX probe checks transformation and editing.
The [Vite integration test](../testbench/review-vite.ts) covers live
WebSocket updates separately.
