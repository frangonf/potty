# Rust source and notice supplement for the Node guest

The ordinary ARM64 Node image includes `libtemporal_capi.so`. The
[layer kit](review-sources.md) contains its source tree, Cargo vendor
directory and Nix recipes. This optional private supplement connects
the actual ELF dependency record to those inputs and collects the
matching Rust library notices, compiler source and Nix patches.

## Reproduce the collection

Use the pinned Linux x64 development shell and a trusted checkout.
Collect and verify [both ordinary kits](review-sources.md#gather-both-source-kits)
first. Only pass your own layer kit to the collector. Keep all output
outside the site and any review artifacts. Allow about 600 MiB in the
Nix store for the two upstream Rust archives and 540 MiB per output.

```sh
layers="$PWD/dist/review-layer-sources"
mkdir -p .potty-dev
work=$(mktemp -d "$PWD/.potty-dev/rust-review-XXXXXXXX")
node --test testbench/review-rust-sources.test.ts
index=$(nix-build --no-out-link --max-jobs 1 --cores 1 nix/review-rust-sources.nix)
python=$(node -p 'require(process.argv[1]).python' "$index")
"$python" -ISB testbench/review-rust-material.py
(cd "$layers" && sha256sum --quiet --check SHA256SUMS)
node packaging/review-rust-sources.mjs "$layers" "$work/supplement"
(cd "$work/supplement" && sha256sum --check SHA256SUMS)
```

Use a new absolute output path each time. If a check fails, discard
the incomplete output. For a repeatability check, collect again under
`"$work/repeat"`, verify its checksums and compare both `SHA256SUMS`
files with `cmp`. Neither the ARM64 library nor an upstream compiler runs
during collection.

## Read the evidence

- `inventory.json` binds the ordinary Node image to the layer inventory,
  checksums and two source archives. The collector compares the complete
  disk with the startup profile and the library inside EROFS with its
  exact Nix closure member. It reads the ELF `.dep-v0` section with
  `readelf` and bounded zlib decompression.
- Both layer archives must match their pinned source trees by file name
  and contents, including hard-linked copies. The workspace and vendor
  lockfiles must agree. Each recorded crate has a matching manifest and
  lock entry. Registry records also require matching package checksums
  in the lockfile and Nix vendor metadata. These checks use the locked
  vendor tree. They do not download individual crates from the registry.
- `crates` retains graph order, zero-based dependency indices, build
  markers and the original license expressions. Look under
  `notices/local/` and `notices/crates.io/` for the individual texts.
  `zoneinfo_rs` inherits the workspace license and has no separate
  license files in this release. Its record points to the root texts.
- The [Nix recipe](../nix/review-rust-sources.nix) checks the selected
  ARM64 compiler against the actual build inputs of `temporal_capi`.
  The host must resolve the same compiler source and patches.
  `inputs/` contains those bytes. The base layer kit has the locked
  nixpkgs build recipes.
- `notices/rust/` contains the source release's license texts, REUSE
  metadata, library lockfile and version evidence. Rust supplies
  `COPYRIGHT-library.html` in its binary release. The collector reads
  only that document and the release commit from the ARM64 archive.
  Review the unchanged document offline as `COPYRIGHT-library.html.txt`.
  The source, binary release and embedded standard library path must
  identify the same compiler commit.

## Observed on 2026-12-31

The Node profile contained `temporal_capi-0.2.6` built with
`zoneinfo64,compiled_data`. The guest library exposed 67 Cargo packages.
Four belong to the workspace and 63 to crates.io. Of those 67, 18 were
marked `build`. The kit preserves six workspace and 98 registry notice
files and 22 Rust notices and supporting records. The compiler commit
was `20ddd01716a87c0fcf06ae4752d85a4abc15bcdf`.

The [verified layer kit](review-sources.md#local-verification-on-2026-12-31)
passed all 165 checks. Two independent supplement runs against it passed
all 136 checks each. Their identical `SHA256SUMS` files had SHA-256
`99e71b989bdefa7a777eb883a8890908fc7aabdd743ed8f3f6703d3259f1b3a5`.
That comparison includes the collector source and the companion kit's
checksums. Changes to either can change this result.

| Input                                                                                                                            | SHA-256                                                            |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Ordinary Node EROFS                                                                                                              | `c280d8319fc6493391fe24746dd068c1efba97c24e240d3c22381762e4187ff3` |
| ARM64 `libtemporal_capi.so`                                                                                                      | `c09b2e41a0166d023ad71787f099d35dcbee66da8dbabca16dc65e2dbc3efcbe` |
| [Rust 1.100.1 source](https://static.rust-lang.org/dist/rustc-1.100.1-src.tar.gz)                                                | `67a6e519b177b5f62cb3685a200527fc0fc685df40a33ca2017f14bafd6bf710` |
| [ARM64 release carrying the report](https://static.rust-lang.org/dist/2026-11-27/rustc-1.100.1-aarch64-unknown-linux-gnu.tar.xz) | `1c195c642704e29d908f784e4df6b3fd90bc792f8ac8a1b222b1dfa36c8f9e40` |
| `COPYRIGHT-library.html`                                                                                                         | `626556344c12679d7cab2c1aa2ce80de01937b62c2c88c62f0650a469be18799` |

The Cargo record and standard library report describe different sets
of sources. Neither identifies the exact code retained after linking.
The crate notice search covers standalone files in each recorded crate
root. Inspect embedded notices, generated data and patches separately.
Keep the output private pending review. A complete isolated rebuild
from the kits and a distribution decision remain open.
