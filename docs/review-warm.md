# Optional review startup pack

Use ordinary verified disk ranges by default. A trusted installer can
supply an additional immutable file containing the public runtime blocks
in the order selected by the image profile. Every review still starts a
new Linux kernel and fresh processes. No reviewer memory, command history,
network grant, project code or database is part of the pack.

## Build and load

Run the packer only in a trusted image build. Generate the same disk plan
as the reviewer. The URL and both digests must come from authenticated
installer metadata, outside the PR. Keep the existing range server. It
provides the rest of the disk, and the complete fallback.

```js
import { buildDiskPlan } from './packaging/review-disk.mjs'
import { buildReviewWarm } from './packaging/review-warm.mjs'

const disk = buildDiskPlan(image, '/runtime/base.erofs', profile.ranges)
const result = buildReviewWarm(image, disk, '/runtime/base.pack', 384)
if (result) {
  // Write result.bytes to the immutable pack URL.
  disk.template = result.template
  // Pass this disk to createEnvironment in the trusted host.
}
```

The builder verifies the source disk digest and memory budget. A disk with
no prefetch plan needs no pack. The worker starts kernel creation and
fetch together. A request for an included region waits for verification.
The worker checks the kernel pin, image identity, memory setting, exact
decoded size, full pack SHA-256 and each individual block digest.
An invalid pack falls back to normal verified reads. If the first profiled
block is already in Cache Storage, Potty prefers the existing verified
cache path. A corrupt cached block still requires a fresh range read.

The pack and the retained block cache each have a 64 MiB limit. Independent
block buffers allow eviction. During verification the worker can temporarily
hold both the downloaded pack and its block copies. Requests avoid
credentials and redirects and require the host origin. Complete the
[image distribution review](../THIRD_PARTY.md#branch-preview-example)
before hosting either file.

For a first-use profile, [segmented startup](review-segments.md) lets the
guest use verified pages while later parts download. Both layouts can be
created through the [Node SDK](review-build-sdk.md#let-the-guest-start-reading-during-download).

## Local comparison

Use the [development toolchain](development.md#toolchain). Keep other
latency experiments idle. This test needs Node and Chromium with JSPI.

```sh
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
export POTTY_FASTAPI_BASE="$(nix-build --no-out-link nix/branch.nix --argstr backend fastapi)"
node --test testbench/review-warm.test.ts
node testbench/review-warm.ts
```

The last command checks both runtimes in sequence. Pass `node` or
`fastapi` as its last argument for one image. All transfers stay inside
synthetic Playwright routes with fresh Chromium contexts. The disk
comparison schedules a shared 50 Mbit/s budget and 20 ms per reply.
Time starts after kernel bytes are loaded and verified and ends at the
first successful parsed SQLite API response in the guest. It includes
kernel startup, disk reads, HTTP server initialization and Playwright's
transfer overhead. Page startup, kernel transfer, PR artifact download
and frontend rendering are outside this comparison.

One run on a shared Linux x64 host with Chromium 161.0.8219.4, one guest
CPU, 384 MiB and Unkernel `0.3.0-261211-8c60aa6` gave these results.

| Runtime            | Disk bytes in both paths | Ordinary requests | Pack requests including missing ranges | Ordinary first data | Pack first data |
| ------------------ | -----------------------: | ----------------: | -------------------------------------: | ------------------: | --------------: |
| Node and SQLite    |               28,688,384 |               157 |                                      2 |             6.474 s |         7.015 s |
| FastAPI and SQLite |               25,911,296 |               243 |                                      5 |            20.923 s |        17.574 s |

A separate incompatible-memory-budget run used normal ranges and reached
the API on both images. That run had no bandwidth shaping. The pack
reduced request counts. Node took longer to return its first data.
One sample per configuration cannot establish a speed advantage. Repeat
on the target host before opting in.

## Why shared memory templates remain blocked

The separate compatibility probe uses an offline, credential-free Node
fixture with the pinned kernel and Nix image. It executes only fixed
runtime imports and a public boot identity check. It captures no PR
input, host mount, network session or interactive terminal. The test
encodes and compresses one snapshot and passes it in memory to two
isolated Chromium contexts. It writes no snapshot file and starts no
network server. The browser checks the compressed digest, a 64 MiB
compressed limit, a 128 MiB sparse limit and the exact single-CPU,
384 MiB kernel geometry and read-only disk binding before decoding.

| Runtime | Sparse bytes | Gzip bytes | Decode including local transfer |      Restore | First identity probe including transfer |
| ------- | -----------: | ---------: | ------------------------------: | -----------: | --------------------------------------: |
| Node    |   27,789,744 |  4,879,935 |                    240 / 219 ms | 103 / 121 ms |                            549 / 559 ms |
| FastAPI |   30,607,966 |  4,902,715 |                    282 / 300 ms | 105 / 128 ms |                            544 / 634 ms |

Both restored guests retained their source's Linux boot ID on each image.
The guest reports the boot ID as read-only. Independent UUID queries
returned different values. That observation cannot establish that all
inherited entropy state was refreshed. The pinned restore API provides
no reviewed identity rotation and reseeding contract. Changing an
application identifier would leave inherited kernel state in place.
Keep VM memory out of all shared artifacts. The production loader accepts
only verified immutable disk bytes and has no memory import path.
Revisit the decision only with a reviewed runtime contract, independent
identity checks and a separate distribution review.
