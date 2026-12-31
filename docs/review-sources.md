# Source and notice review for the browser runtimes

Keep the images private. The source collector helps compare a build with
its inputs. It cannot grant permission to distribute the build.
Follow [the distribution review](../THIRD_PARTY.md#branch-preview-example)
and keep the exact image hashes with the review record.
For Vite or the optimized Node or FastAPI disks, also collect the
[derived image kit](review-derived-sources.md) after the two ordinary kits.

## Verify the two ARM64 images

Use the [pinned development shell](development.md) on Linux x64 and a
trusted checkout. The index check reads the two outputs of
[branch.nix](../nix/branch.nix). It can build or fetch the images. It does
not need to download the extra runtime source archives.

```sh
node --test testbench/review-sources.test.ts
node packaging/review-sources.mjs --index
```

The check compares each complete `base.erofs` size and SHA-256 with the
[Node](../packaging/branch-profile.json) and
[FastAPI](../packaging/branch-fastapi-profile.json) startup profiles.
It requires exactly one package record with license and source inputs
for each store path copied into either guest. It rejects duplicate paths
and unknown dependencies. Investigate discrepancies before changing the
profiles or [the package mapping](../nix/review-sources.nix).

## Gather both source kits

Use new directories outside the sites. The first command group collects
the Unkernel sources, Linux, BusyBox and the Alpine recipes and inputs.
The second adds the exact locked nixpkgs tree, runtime source archives,
patches, Rust vendor trees, Python modules and the Potty launcher recipe.
They serve different parts of the same image.

```sh
mkdir -p dist
pnpm package:sources "$PWD/dist/review-guest-sources"
(cd dist/review-guest-sources && sha256sum --check SHA256SUMS)
node packaging/review-sources.mjs "$PWD/dist/review-layer-sources"
(cd dist/review-layer-sources && sha256sum --check SHA256SUMS)
```

The additional Nix downloads were about 419 MiB with the guest images
already available. The final two kits take about 720 MiB together.
Allow additional space in the Nix store. No command uploads the output.

To check repeatability, run the layer collector again in another new
directory using the same checkout and store inputs. The pinned bsdtar
omits the gzip creation time for locally archived directories. The
collector preserves member times and copies upstream file inputs verbatim.

```sh
node packaging/review-sources.mjs "$PWD/dist/review-layer-repeat"
(cd dist/review-layer-repeat && sha256sum --check SHA256SUMS)
cmp dist/review-layer-sources/SHA256SUMS dist/review-layer-repeat/SHA256SUMS
```

## Read the evidence

Start with `inventory.json` in the layer kit. Use each image's `paths`
to find shipped outputs in `packages`. Follow each package's `sources`
to its `inputs` record. Paths under the `recipe.input` prefix are in the
nixpkgs tree archive, including local patches. Directory archives contain
the contents of the named tree. File inputs keep the original bytes. The
manifest maps Nix names containing query characters to portable filenames.

Each input with matching license or notice filenames has a `noticeFile`
and a list of the archive members read into that file. This search includes
nested libraries and can include test-only files. It can miss notices in
source headers, other languages or unusual paths. Review the original
source trees. Check the actual linked libraries and any applicable runtime
exceptions. The `licenses` fields reproduce Nix package metadata and can
cover more components than the specific outputs in an image.

### Shared runtime notices

The [GNU C Library 2.44 archive](https://ftp.gnu.org/gnu/libc/glibc-2.44.tar.xz)
contains a separate `glibc-2.44/LICENSES` file with third-party notices.
Check for it in the glibc entry list alongside `COPYINGv2`, `COPYINGv3`
and the library license texts. The SHA-256 of that individual member is
`b22a69aa3f80a5201818c66cb0df0f25f9fa13cf5861b0093a058dbd12d50dce`.
Both guest images include glibc.

The [Node 26.15.1 release](https://nodejs.org/en/blog/release/v26.15.1)
tarball contains the full upstream `LICENSE` and nested notices, including
scoped npm packages. The extra source files do not establish which npm
components are installed in the slim ARM64 runtime. Review the actual
closure, the GCC `COPYING.RUNTIME` text and the selected libraries.

The ARM64 Node closure contains `libtemporal_capi.so` from
`temporal_capi-0.2.6`. The library identifies
[Rust 1.100.1](https://github.com/rust-lang/rust/releases/tag/1.100.1)
and contains references to `library/std` and `library/alloc`. The layer kit
includes the crate and its vendored sources. Collect the separate
[Rust supplement](review-rust-sources.md) to verify the exact library
in the image and retain its crate notices and the matching toolchain's
`COPYRIGHT-library.html`. The layer kit's filename search excludes HTML.

### Python-only attribution check

The [zipp 4.1.2 release](https://pypi.org/project/zipp/4.1.2/#files)
needs a separate check. Its Nix source tree lacks a license file and its
build recipe removes the step that normally downloads one. The collector
keeps the [SHA-256-pinned source distribution](https://pypi.org/pypi/zipp/4.1.2/json)
in `noticeInputs` for the generated license. It leaves the image unchanged.
The [PyPI release metadata](https://pypi.org/pypi/zipp/4.1.2/json)
lists Jason R. Coombs as author and declares MIT. The source distribution
and wheel have byte-identical license text with the literal holder
placeholder `<copyright holders>`. Keep the original text. Record the
author credit separately and seek upstream confirmation before naming a
holder. The Node closure has no zipp dependency.

| Compared item                 | SHA-256                                                            |
| ----------------------------- | ------------------------------------------------------------------ |
| `zipp-4.1.2.tar.gz`           | `cf474b90b07ea932637e17c6b9479de2b2882900b0d311bdaf4f5c000a15a97f` |
| `zipp-4.1.2-py3-none-any.whl` | `b30cb6cd253122169c47de245ca24a86bac2a5d3802ba15bf7ba6414eb9e144d` |
| `LICENSE` in both archives    | `9755a18519666e5f0f4cae3daad3d7012bcae48a600b31237d75e9fe134e6683` |

The wheel was checked independently. Only the sdist is a supplemental
notice input. All seven Python files in the wheel matched the sdist and
the [pinned source tree](https://github.com/jaraco/zipp/tree/v4.1.2).

## Local verification on 2026-12-31

The locked nixpkgs revision was `c0eafb79b26b6750abc8e131123b2c407ecdcc4b`.
All 62 distinct store paths mapped to 60 package records. Two paths belong
to the generated Python launcher and module tree. GCC supplies multiple
library outputs. The two images share 11 paths.

The local source collection and checksum verification passed for all
28 guest kit files and 165 layer kit files. The layer inventory records
97 distinct additional inputs and 938 candidate notice entries. The
updated search preserved all 890 earlier matches and added 25 scoped
npm notices plus 23 standalone texts across the archives. Every
package had at least one matched notice or a local Potty license. The
zipp attribution issue still needs a decision.

Two independent layer collections produced identical `SHA256SUMS`
files with SHA-256
`bf36d912f24a2df5238b616460a3204de60b416298be4bf5fcfe8c4a37460289`.
Both passed all 165 checks. The 64 file inputs matched their original
bytes. The 34 locally generated archives, including the nixpkgs tree,
differed from the earlier archives only in the gzip time field.

| Guest   | Store paths | Image bytes | SHA-256                                                            |
| ------- | ----------: | ----------: | ------------------------------------------------------------------ |
| Node    |          29 |  72,876,032 | `c280d8319fc6493391fe24746dd068c1efba97c24e240d3c22381762e4187ff3` |
| FastAPI |          44 | 123,179,008 | `c517c103fc49eebf5b94d223237fc6a4c6a3d7944e81b8f72fff8e581280a3f1` |

This inventory covers the two runtime images. Review the SDK, frontend
dependencies, PR payload, optional development tools and graphical fixtures
separately. A complete rebuild from the assembled sources in isolation and
a human license review remain open.
