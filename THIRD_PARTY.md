# Third-party software

Potty's own source uses the [MIT license](LICENSE). Building Potty downloads
components with their own licenses. The project reviews source publication
and distribution of those builds separately.

## Source publication

Before making the repository public, merge the reviewed stack and check
the resulting `main` while the repository is still private.

- Confirm that `LICENSE`, this inventory and the [security policy](SECURITY.md)
  are present. Keep the workspace packages marked `private` in their manifests.
- Run `devenv tasks run potty:check` and `pnpm check:licenses` using the
  [pinned toolchain](docs/development.md#toolchain). Run
  `devenv tasks run potty:policy` with full Git history.
- Review tracked files and history for private data, vendored code and
  generated binaries. Check commit identities, discussions, attachments,
  [Actions logs](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility)
  and artifacts separately. Secret scanning covers only part of this review.
- Check that releases, package registries and hosted sites do not expose
  unreviewed builds. Verify the private reporting channel when visibility changes.

Publishing just the source tree does not require preparing a binary release.
Apply the following checks before sharing packages or hosting a browser build.

## Testing tools

The root development dependencies include fast-check (MIT) for generated
tests and StrykerJS (Apache-2.0) for mutation tests. StrykerJS uses
[caniuse-lite](https://github.com/browserslist/caniuse-lite) under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
[minimatch](https://github.com/isaacs/minimatch) and its dependency
[@isaacs/nonrecursive-glob-match](https://www.npmjs.com/package/@isaacs/nonrecursive-glob-match)
both use the
[Blue Oak Model License 1.0.0](https://blueoakcouncil.org/license/1.0.0).
These package-specific license reviews cover local and CI tooling only.
Keep these tools out of shipped builds. Review attribution and notices
again before distributing any of them.

## Before distributing builds

- Build from a recorded commit into new output directories. Record the target
  and builder's umask. Verify input provenance, archive signatures where
  available, and extracted files against the checksum manifest.
- Inspect the files recipients actually get. Keep Potty's license and the
  relevant notices below, including the complete Node.js license for a
  bundled runtime. Exclude credentials, local state and test servers.
  `pnpm check:licenses` checks installed npm metadata only.
- For browser guests, [prepare the matching source](#distribute-a-browser-guest-build)
  and check that recipients can download it alongside the build.
- Test install, upgrade, rollback and removal on a clean target as an ordinary
  user. For system installs, verify directory access and runtime execution
  from an account other than the builder's. Keep session state private.
- Review signing, the [update policy](docs/update-policy.md) and the [platform acceptance criteria](docs/platform.md#acceptance)
  for each target before release.

## Bundled in builds

| Component                                                                                                 | License                                     | Where it ends up                       |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------- |
| [Node.js](https://github.com/nodejs/node) runtime                                                         | MIT and others, see its LICENSE             | Platform and Obsidian packages         |
| [@lydell/node-pty](https://github.com/lydell/node-pty)                                                    | MIT                                         | Platform and Obsidian packages         |
| [fflate](https://github.com/101arrowz/fflate)                                                             | MIT                                         | Sidecar and browser guest              |
| [ghostty-vt-js](https://github.com/gkoreli/ghostty-vt-js), with Ghostty, ghostty-web and xterm.js notices | MIT                                         | Sidecar and browser guest              |
| [ws](https://github.com/websockets/ws) 8.23.4                                                             | MIT                                         | Platform CLI WebSocket pairing         |
| [React](https://github.com/facebook/react), React DOM and Scheduler                                       | MIT                                         | React workspace                        |
| [@noble/hashes](https://github.com/paulmillr/noble-hashes)                                                | MIT                                         | Browser guest                          |
| [Unkernel](https://github.com/pithings/unkernel) JavaScript SDK                                           | MIT                                         | Browser guest and network SDK          |
| Unkernel kernel bundle (`unkernel.wasm`), with Linux and BusyBox                                          | GPL-2.0                                     | Browser guest                          |
| Alpine Linux image (`alpine.erofs`)                                                                       | Per package, includes GPL-2.0               | NetBird workspace                      |
| [NetBird](https://github.com/netbirdio/netbird) client and its Go modules                                 | BSD-3-Clause, MIT, Apache-2.0, ISC, MPL-2.0 | NetBird workspace and `@potty/netbird` |
| [Go](https://go.dev) runtime and `wasm_exec.js`                                                           | BSD-3-Clause                                | NetBird workspace and `@potty/netbird` |

The platform includes the CommonJS entry and JavaScript modules from
`ws` with their notice in `lib/node_modules/ws/LICENSE`. The CLI loads
them for an explicit `potty connect --ws-path` grant. No optional native
add-ons are included.

Keep `netbird.wasm` with `go-LICENSE`, `netbird-LICENSE`, `netbird-modules.txt`
and `netbird-THIRD-PARTY.txt` in both the workspace and the standalone socket
package. Check the source links for [MPL-2.0](https://www.mozilla.org/en-US/MPL/2.0/)
modules in the Go notices. The build stops on a module with an unreviewed
license or if an AGPL NetBird directory is linked in.

## Distribute a browser guest build

The browser builds in `dist/workspace/`, `dist/preview/`, `dist/iroh/` and `dist/netbird/`
and the packed `@potty/session` include `unkernel.wasm`. The NetBird workspace also
includes Alpine. For these [GPL-2.0 components](https://opensource.org/license/gpl-2.0),
publish matching source at the same location for as long as the build is
available. In the development shell, choose a new output directory and
verify the collected files.

```sh
mkdir -p dist
sources="$PWD/dist/guest-sources"
pnpm package:sources "$sources"
(cd "$sources" && shasum -a 256 -c SHA256SUMS)
```

The download is about 230 MB. It includes Unkernel and its Linux patches,
Linux itself, and recipes and inputs for both BusyBox builds and every Alpine package.
Git objects and checksums are verified against the pins in
`packaging/sources.mjs`. Update them together with the `unkernel` version.

Keep `SOURCES.txt` with the browser guest and `alpine-PACKAGES.txt` with the
Alpine image in the NetBird workspace.
After changing the Alpine pin, run `node packaging/alpine-inventory.mjs
ALPINE_EROFS` and review the diff.

This describes how the project handles these licenses. It is not legal advice.

## Development and tests only

TypeScript and Playwright are Apache-2.0. esbuild, Prettier and the
type packages are MIT.

The optional [terminal SSH fixture](testbench/ssh-fixture/) uses
[creack/pty](https://github.com/creack/pty) (MIT), Go and its
[crypto](https://go.googlesource.com/crypto/),
[term](https://go.googlesource.com/term/) and
[sys](https://go.googlesource.com/sys/) modules (BSD-3-Clause).
It is a local test executable. No client or SDK bundles it.
The tg and PixelGUI checks use separately supplied builds.

The NetBird relay test compiles `testbench/netbird-relay/server.go` against
NetBird's `signal/` and `relay/` packages, which are **AGPL-3.0**. The
resulting `dist/netbird-lab/lab` binary is a local test server. Never
package or publish it. The browser client imports none of NetBird's AGPL
directories.

## Branch preview example

The private [branch preview](examples/branch/) bundles Hono 5.0.6,
@hono/node-server 2.2.0 and React (all MIT). Its `base.erofs` image combines
the pinned Alpine image with Node.js and its library closure from the locked
nixpkgs. That closure includes GNU libc and GCC runtime libraries.
`pnpm package:sources` does not cover the added packages. Before publishing
the image, review the paths in `node-closure.txt` and collect their notices
and matching source.

The private [FastAPI variant](examples/branch/fastapi.md) shares React and
the Alpine image. Its separate ARM64 image adds Python 3.14.11, FastAPI
0.162.0, Uvicorn 0.54.0 and SQLite 3.54.1 from locked nixpkgs.
`dist/branch-fastapi/python-licenses.json` records the following package
metadata for the pinned interpreter and Python modules.

| License      | Packages                                                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Python-2.0   | CPython, typing-extensions                                                                                              |
| MIT          | FastAPI, annotated-doc, annotated-types, anyio, deprecated, h11, pydantic, pydantic-core, toml, typing-inspection, zipp |
| BSD-3-Clause | Uvicorn, click, idna, Starlette                                                                                         |
| BSD-2-Clause | wrapt                                                                                                                   |
| Apache-2.0   | importlib-metadata, opentelemetry-api                                                                                   |

Keep `python-closure.txt` alongside that inventory and outside both served
sites. The closure also includes native packages such as SQLite, Bash,
GNU libc, GCC runtime libraries, Readline, GDBM and OpenSSL.
`pnpm package:sources` does not cover this closure. Keep the image private
until notices and matching source have been reviewed for every added path.

The [review source collector](docs/review-sources.md) inventories both Nix
closures against the pinned images and gathers a supplemental kit of source
and license inputs. It complements `pnpm package:sources`. Review the
upstream notices, including the zipp license's placeholder copyright
holder, and check a rebuild in isolation before distributing either image.

The ARM64 Node closure includes `temporal_capi-0.2.6`. Retain the
[Rust source and notice supplement](docs/review-rust-sources.md) with its
layer kit. The supplement maps the library's Cargo record to 67 packages,
including 18 marked for the build. It also collects the Rust 1.100.1 source,
Nix patches and upstream standard library report. Review the retained code
and generated data separately.

The [alternate Node disk](docs/review-node.md) repacks the same ARM64
Node closure with different EROFS compression settings and a new startup
profile. It adds no guest packages. Retain the original source kit, both
image recipes, notices and profile. Keep the repack private pending the
same review as the original.

The private [alternate FastAPI build](docs/review-python.md) recompiles
existing CPython caches and omits the optimized cache variants. It includes
the same package closure as the FastAPI image. Keep the transformation
script in [the Nix recipe](nix/review-python.nix) with that image's sources.
See the [derived runtime source kits](docs/review-derived-sources.md) for
the developer image and alternate Node and FastAPI disks. Keep them private pending
review, including the bundled native and compiler runtime components.

## Optional development image

The separate [Vite guest](examples/review-vite/) adds a
[locked pnpm workspace](examples/review-vite/runtime/) to the Node image.
Installed components include Vite 7.3.8, Rollup 4.71.1 and its Linux ARM64
binding, esbuild 0.28.2 and its Linux ARM64 binary, PostCSS 8.5.35,
@types/estree 1.0.11, fdir 6.5.0, nanoid 3.3.20, picomatch 4.0.7,
tinyglobby 0.2.17 (MIT), picocolors 1.1.1 (ISC) and source-map-js 1.3.0
(BSD-3-Clause). The editable demo includes a separate React DOM bundle
(MIT). Keep this image private pending review of the upstream notices,
bundled dependencies, native components and base image sources.

## Multi-service review example

The private [Parcel board fixture](examples/review-compat/README.md)
pins Hono 5.0.6, `@hono/node-server` 2.2.0, Vue's runtime 3.5.30
and Express 5.2.1 (MIT) in a separate pnpm workspace. The remaining
bundled JavaScript dependencies use the MIT, ISC or BSD-3-Clause license.
The ARM64 static server links the Go 1.27.5 runtime and standard library
from Nix (BSD-3-Clause) and uses no external Go modules. The builder
includes the Go license and each bundled package's notices in
`dist/licenses.txt` inside the fixture.

The private [Clay Club fixture](docs/review-django.md#sources-and-notices)
bundles Svelte 5.55.7, esm-env 1.2.2 and clsx 2.1.1 (MIT) from a separate
pnpm lock. A guest ZIP carries source and bytecode from Django 5.2.20,
asgiref 3.13.0 and sqlparse 0.6.1 (BSD-3-Clause). The capacity server
uses Rust 1.100.1 with the ARM64 Linux musl target and no external crates.
The build collects JavaScript licenses, Python notices and Django's
LICENSE.python, Rust's copyright inventory and license texts, and the
musl 1.2.5 notice in `dist/licenses.txt` inside the fixture. The Python
image has its own source and distribution requirements.

The private [Night shift example](docs/review-next.md#dependency-inventory)
uses the standalone output of Next.js 16.5.3 with React 19.3.1 (MIT).
Its [separate lock](examples/review-next/pnpm-lock.yaml) also pins
`@swc/helpers` and `baseline-browser-mapping` (Apache-2.0),
`caniuse-lite` (CC-BY-4.0), `picocolors` (ISC) and `source-map-js`
(BSD-3-Clause). Keep `dist/notices.txt` inside the fixture. Review the
bundled Next.js notices and transitive licenses before any distribution.

## Private graphics lab

The [Linux graphics lab](examples/graphics/README.md#sources-and-notices)
uses SDL3 3.4.22 (Zlib), statically linked with musl and the compiler
runtime of Zig 0.17.1 (MIT). The private output includes the licenses of
SDL and Zig and musl's COPYRIGHT with its individual notices. The optional
graphics SDK uses the pinned Unkernel browser runtime and `@noble/hashes` already listed above.

The optional Qt guest adds Alpine ARM64, Nixpkgs Qt Base and Qt Declarative
6.12.1 including Qt Quick, QML, linuxfb and evdev plugins, DejaVu Fonts
2.37, and their runtime closure. `dist/graphics/notices/qt-closure.txt`
records the Nix inventory. Keep it private until individual module
licensing, matching sources, relinking, font notices and remaining
Alpine and Nix inputs have been reviewed.

Drafts uses Zig 0.17.1's libc++ headers. The private build includes
`libcxx-LICENSE` and dynamically links Qt 6.12.1 Widgets, libstdc++
and glibc from the same Qt image.

The optional Palette lab includes GTK 3.24.52, JWM 2.4.6, Xvfb 21.1.25,
libX11 1.8.14, libXtst 1.2.6, libXdamage 1.1.7, DejaVu 2.37, glibc and
the Alpine base. The private output includes primary notices and
`notices/gtk-inventory.json` with source references and declared licenses
for each of the 106 pinned ARM64 closure paths. Keep the image private
pending complete review of their licenses, notices, corresponding
sources and relinking obligations. See the [build inventory](examples/graphics/README.md#sources-and-notices).

## Optional Rust examples

The private [Iroh demo](examples/iroh/) builds `iroh_bg.wasm` and
`iroh.js` with Iroh 1.7.0, n0-future 0.3.2, wasm-bindgen 0.2.130
and wasm-bindgen-futures 0.4.80 (MIT OR Apache-2.0), and Tokio 1.55.1
(MIT). The native loopback test server uses iroh-relay 1.7.0
(MIT OR Apache-2.0) and Tokio. The private
[HTTP receiver example](docs/review-native-peer.md) also uses native Iroh
1.7.0 and serde_json 1.0.157 (MIT OR Apache-2.0). Keep both executables
outside the site.
The [lockfile](examples/iroh/Cargo.lock) covers both targets.
`dist/iroh/potty/iroh-crates.txt` lists the WASM dependencies and declared
licenses. Before redistribution, review those dependencies and collect
their notices and the Rust standard library notices.

[Dispatch](examples/ratatui/) links Ratatui 0.30.2 and Crossterm 0.29.0
(both MIT). Its Cargo lockfile records the exact transitive dependency
versions. Include Rust standard library, target runtime and crate notices
with distributed binaries. For the example, `pnpm package:preview` collects
these under `dist/preview/notices/`. It verifies the pinned Rust target's
libc archive before including the [musl 1.2.5 notice](packaging/musl-1.2.5-COPYRIGHT).
The native [dashboard](apps/tui/) uses the same UI libraries and
serde_json 1.0.157 (MIT OR Apache-2.0) with its own lockfile.
The pinned [rust-overlay](https://github.com/oxalica/rust-overlay)
is a build input. The JavaScript packages do not ship a Rust toolchain.

## Optional Cloudflare verifier

The separate [Worker](services/verifier/) pins @cloudflare/sandbox 1.0.3
(Apache-2.0), aws4fetch 1.0.20 and Zod 4.6.7 (MIT). Its container recipe
uses busybox:1.37.0-musl (BusyBox GPL-2.0-only and musl MIT) and the
sandbox shim from docker.io/cloudflare/sandbox:1.0.3. Check upstream
image licenses, notices and corresponding source before redistributing
images. The standard Potty clients do not include these images or the
Worker SDK.
