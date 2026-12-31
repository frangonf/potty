# Source kit for Vite, optimized FastAPI and the alternate Node disk

Keep the images and kits private pending [distribution review](../THIRD_PARTY.md).
The [collector](../packaging/review-derived-sources.mjs) records the additions
to the two [ordinary runtime images](review-sources.md). Keep all three source
kits together. The original guest kit covers Linux, Alpine and Unkernel. The
ordinary layer kit covers the pinned ARM64 Node and Python closures. The
derived kit covers the Vite developer files, the Python bytecode transform,
the alternate Node disk layout and their build inputs.

## Inspect the images

Use a trusted checkout on Linux x64 with the [pinned development
toolchain](development.md#toolchain). Keep these steps separate from PR
builds. Nix may need to download the locked images' inputs. The ARM64
closures require binary substitutes or an ARM64 builder.

```sh
node --test testbench/review-derived-sources.test.ts
node packaging/review-derived-sources.mjs --index
```

The tests use synthetic files and the checked-in lock. The index builds or
reuses the Nix outputs directly. It ignores environment overrides and checks
the size and SHA-256 of all five disks against their profiles. It matches
each inherited Nix path using the ordinary source inventory. It checks the
developer launcher's contents, the installed package names and versions,
the two ELF architecture fields and the lock entries. It skips downloading
the additional source archives. Use a full collection to check every
installed package file.

## Verify the installed site and collect sources

First gather and check [both ordinary kits](review-sources.md#gather-both-source-kits).
The commands below generate a separate, unserved site with all three installed
disks and their [segmented startup packs](review-segments.md). Choose a fresh
directory each time. Keep source kits outside any served directory.

```sh
mkdir -p .potty-dev
work="$(mktemp -d "$PWD/.potty-dev/derived-XXXXXX")"
POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/review-node.nix)"
POTTY_VITE_BASE="$(nix-build --no-out-link nix/review-vite.nix)"
POTTY_FASTAPI_BASE="$(nix-build --no-out-link nix/review-python.nix)"
export POTTY_BRANCH_BASE POTTY_VITE_BASE POTTY_FASTAPI_BASE
pnpm build:review --host https://reviews.example.org \
  --preview 'https://{slot}.apps.example.net' \
  --fastapi --vite --segments --out "$work/site"
node packaging/review-derived-sources.mjs --host "$work/site/host" "$work/kit"
(cd "$work/kit" && sha256sum --check SHA256SUMS)
```

With `--host`, the collector requires an ordinary or alternate Node disk.
It checks Vite and either FastAPI variant when installed. It independently
selects the pinned profile by runtime, disk size and digest. It compares
the installed disk bytes, filenames and range plans, the 512 MiB Python
plan if present, and every declared pack or segment with a fresh build.
When a pack has a Brotli sidecar, the collector bounds the decoded length,
compares it with the original and checks for trailing data. Extra disk
or pack files fail verification. The `host` record contains the checked
names, sizes, digests and segment metadata. Other site assets, including
WASM, JavaScript and workload files, need their own checks. Use `--host`
with `--index` to skip archive collection, or omit `--host` for Nix evidence only.

## Read the evidence

- `inventory.json` contains the nixpkgs pin, full image hashes, the
  inherited closure paths, package records and source archive records.
  Compare each parent image hash with its entry in the ordinary layer kit.
  Follow the package names and store paths there for source files, patches
  and license metadata.
- `nix/`, `devenv.lock`, `LICENSE`, `packaging/` and
  `examples/review-vite/runtime/` preserve the build recipes, image
  profiles, project license, Vite launcher, package manifest and nested
  pnpm workspace and lock. The [Node repack](review-node.md) retains all 29
  paths in the original closure. The kit includes its startup profile and
  ordering trace alongside the Django read profiles. The [Python recipe](../nix/review-python.nix)
  regenerates bytecode for immutable dependencies and omits the two
  optimized cache variants. It carries forward the same 44 package and
  launcher paths. The collector compares the Python closure and module
  license files byte for byte with the base image's records.
- `npm/` contains the actual published archives for packages installed
  in `/opt/vite/node_modules`. The [Nix recipe](../nix/review-derived-sources.nix)
  extracts only `/opt/vite` from the verified disk. It fetches the
  matching npm tarballs using the [nested lock](../examples/review-vite/runtime/pnpm-lock.yaml)
  SHA-512 values. The collector verifies these hashes again and compares
  each installed file with its archive member, recording size and SHA-256.
  It reads archives through the pinned bsdtar without executing their code.
- `sources/` adds the pinned release trees of Vite, esbuild and Rollup,
  plus the Go and x/sys sources matching the versions embedded in esbuild.
  Follow each `project` field to the corresponding record in `projects`.
  The `@esbuild/linux-arm64` tarball lacks a separate license file.
  Review the esbuild, Go and x/sys notices together. Rollup's native
  package includes a substantial bundled-dependencies notice.
- `notices/` groups matching license, copyright, notice and patent text by
  input. Each `notice.entries` list names the original members. The search
  includes some unrelated test fixtures and may miss inline attributions.
  Review the original inputs, bundled JavaScript and native dependencies,
  including Rust crates, before any distribution decision.

## Local verification on 2026-12-31

| Disk                                  |       Bytes | SHA-256                                                            |
| ------------------------------------- | ----------: | ------------------------------------------------------------------ |
| [Alternate Node](review-node.md)      | 183,816,192 | `390966a9200f78c14261eb22bf6ca664d0c962487b98c866dbaff8aaa55f8aee` |
| [Vite](../nix/review-vite.nix)        |  78,938,112 | `48e7be9037b8bd5a0cccb6fcb340b0947051ef89807d0c32ff5c9c7eda550cc4` |
| [Optimized FastAPI](review-python.md) | 110,497,792 | `3bf7d652255efb84b889c0ecd32df42c2a16b140fc90e9d3475cdb8431f8b2c8` |

On Linux x64, 13 npm tarballs matched all 216 installed files
(18,529,675 bytes). The two ARM64 tarballs were
`@esbuild/linux-arm64@0.28.2` and `@rollup/rollup-linux-arm64-gnu@4.71.1`.
Together with the five project archives the collector found 74 candidate
notice entries. Two collections against the same three installed disks
and 39 startup parts produced identical checksum lists. Both passed
all 60 file checks. The verified site had 13 alternate Node parts,
11 Vite parts and 8 and 7 parts respectively for the 384 MiB and 512 MiB
Python plans. The derived kit occupied about 57 MiB.

These checks establish byte matches for the installed packages and the
inspected Nix outputs. Rebuilding the native binaries from upstream sources,
a clean offline rebuild of the entire stack and human license review remain
open. Review the [ordinary kit's zipp issue](review-sources.md#read-the-evidence)
as well. The SDK, browser application, graphics fixtures and any PR payload
need separate review.
