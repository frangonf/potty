# Optional FastAPI disk experiment

The [Nix build](../nix/review-python.nix) derives a separate ARM64 disk
from the pinned FastAPI image. The ordinary site still defaults to the branch image. The trusted installer
recognizes [this second profile](../packaging/review-python-profile.json)
only for the matching length and SHA-256. It generates fresh range digests
from the selected disk. The browser SDK and review artifact are unchanged.

## Reproduce

Use the repository [development shell](development.md) and locked workspace
dependencies. Run on an idle machine, with no concurrent measurements.

```sh
export POTTY_FASTAPI_BASE="$(nix-build --no-out-link nix/branch.nix --argstr backend fastapi)"
unset POTTY_REVIEW_PYTHON
node testbench/review-python.ts --trace
export POTTY_REVIEW_PYTHON="$(nix-build --no-out-link nix/review-python.nix)"
node testbench/review-python.ts --trials 3
mkdir -p .potty-dev
node testbench/review-python.ts --profile > .potty-dev/review-python-profile.json
nix-build --no-out-link --check nix/review-python.nix

# Test the transformed image without changing the branch preview experiment.
POTTY_FASTAPI_BASE="$POTTY_REVIEW_PYTHON" pnpm build:review --demo --fastapi
node testbench/review-startup.ts --runtime fastapi --trials 3
```

The [probe](../testbench/review-python.ts) builds the fixed synthetic
[Field notes application](../examples/branch/src/notes.py), runs the
ordinary guest staging and service startup routines, and checks three
seeded SQLite rows. It also checks a valid write, a rejected oversized
note, binary echo and a streaming response before stopping each guest.
It uses one CPU, 384 MiB of guest RAM and no network backend. All HTTP
requests go to the guest's loopback interface.

Each trial uses fresh guests and alternates the order of the two images.
`readyMs` runs from kernel creation to parsing the first checked SQLite
response after readiness. `servicesMs` starts after file staging. Both
exclude loading the local disk into memory, CI preparation, network
transfer, the review snapshot, browser rendering and the SDK host.
`--trace` adds Python import instrumentation and should be run separately.
`--profile` emits the selected disk's size, SHA-256 and ordered byte ranges.
It contains no source bytes, guest memory, process state or identities.

## Observations

The measured Linux x64 build used Nixpkgs
`c0eafb79b26b6750abc8e131123b2c407ecdcc4b`, Node 26.15.1 and Unkernel
`0.3.0-261211-8c60aa6`. Both Linux ARM64 guests ran CPython 3.14.11,
FastAPI 0.162.0, Pydantic 2.14.4 and Uvicorn 0.54.0.

| Measurement                   |                   Pinned |                Candidate |
| ----------------------------- | -----------------------: | -----------------------: |
| EROFS bytes                   |              123,179,008 |              110,497,792 |
| Disk reads through first data |                    1,194 |                      818 |
| Unique disk bytes read        |               18,976,768 |               17,309,696 |
| Proposed profile bytes        |               23,937,024 |               18,411,520 |
| Proposed profile ranges       |                      239 |                      237 |
| Ready times in ms             | 11,120 / 11,839 / 13,136 | 11,102 / 10,558 / 11,793 |
| Median ready time in ms       |                   11,839 |                   11,102 |

The pinned disk SHA-256 was
`c517c103fc49eebf5b94d223237fc6a4c6a3d7944e81b8f72fff8e581280a3f1`.
The candidate SHA-256 was
`3bf7d652255efb84b889c0ecd32df42c2a16b140fc90e9d3475cdb8431f8b2c8`.

The proposed profiles group observed 4 KiB blocks by first use, increasing
the allowed gap between reads until they fit 256 requests of at most
512 KiB. The existing checked-in FastAPI profile uses a different probe
and covers 24,625,152 bytes. These counts describe planned reads.
Actual browser transfers can differ. The median improvement in the local
probe was 6.2% with only three pairs and variable host load.

## What changed

The baseline already contained valid checked-hash bytecode. One instrumented
run recorded 476 imports, including about 2.45 seconds of self time for
`fastapi.openapi.models`. Much of this work executes at import time even
with a warm disk. The experiment keeps FastAPI's model construction,
validation and serving behavior intact.

During the Nix build, the matching host CPython checks bytecode magic,
checked-hash flags, source hash and fixed Nix source timestamps for 1,184
modules. It recompiles only those immutable inputs in normal mode using
CPython's timestamp and size cache format. This avoids rereading the
source of each imported module in the guest. The experiment omits duplicate
`-O` and `-OO` caches and uses Zstandard level 9 for the disk. The
`-BsuP` launcher and mutable project code are untouched.

Timestamp checks alone cannot guarantee integrity. This optimization relies
on the immutable base image and its independently verified SHA-256 ranges.
Keep it confined to trusted installed dependencies. The alternate image retains the base's Python package and license inventories.
A second Nix build with `--check` reproduced the output byte for byte
on Linux x64. Keep the image private pending the source and notice review.
See [browser measurements](review-performance.md) for user-visible startup.
No compatibility with modified Python dependencies is established here.
