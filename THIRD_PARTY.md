# Third-party software

Potty's own source is [MIT](LICENSE). This repository does not vendor
third-party source. The builds below download and bundle software that
keeps its own license. Anyone who redistributes a build must follow them.

## Bundled in builds

| Component                                                                               | License                                     | Where it ends up                   |
| --------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------- |
| [Node.js](https://github.com/nodejs/node) runtime                                       | MIT and others, see its LICENSE             | Platform and Obsidian packages     |
| [@lydell/node-pty](https://github.com/lydell/node-pty)                                  | MIT                                         | Platform and Obsidian packages     |
| [ghostty-vt-js](https://github.com/gkoreli/ghostty-vt-js), with Ghostty and ghostty-web | MIT                                         | All terminals                      |
| [React](https://github.com/facebook/react), React DOM and Scheduler                     | MIT                                         | React workspace                    |
| [@noble/hashes](https://github.com/paulmillr/noble-hashes)                              | MIT                                         | Browser guest                      |
| [Unkernel](https://github.com/pithings/unkernel) JavaScript SDK                         | MIT                                         | Browser guest                      |
| Unkernel kernel bundle (`unkernel.wasm`), with Linux and BusyBox                        | GPL-2.0                                     | Browser guest                      |
| Alpine Linux image (`alpine.erofs`)                                                     | Per package, includes GPL-2.0               | NetBird workspace                  |
| [NetBird](https://github.com/netbirdio/netbird) client and its Go modules               | BSD-3-Clause, MIT, Apache-2.0, ISC, MPL-2.0 | NetBird workspace (`netbird.wasm`) |
| [Go](https://go.dev) runtime and `wasm_exec.js`                                         | BSD-3-Clause                                | NetBird workspace                  |

`unkernel.wasm` is a separate program that the MIT-licensed code loads and
talks to. Its GPL terms apply to that file and to the Alpine packages that
carry the GPL, not to Potty's own source.

## Distribute a browser guest build

Sharing or publicly hosting `dist/workspace/`, `dist/netbird/` or a packed
`@potty/session` distributes GPL binaries. Publish the matching source from
the same place, for as long as the build is available:

```sh
pnpm package:sources /absolute/new/directory
```

This downloads about 230 MB: Unkernel with its Linux patches, Linux itself,
and the recipe and inputs for both BusyBox builds and every Alpine package.
Git objects and checksums are verified against the pins in
`packaging/sources.mjs`. Update them together with the `unkernel` version.

Keep the notice files in the build. The NetBird workspace adds
`netbird-THIRD-PARTY.txt` with the license of each linked Go module and
`alpine-PACKAGES.txt` with the image contents. The build stops on a module
with an unreviewed license, or if an AGPL NetBird directory is linked in.
After changing the Alpine pin, run `node packaging/alpine-inventory.mjs
ALPINE_EROFS` and review the diff.

This describes how the project handles these licenses. It is not legal advice.

## Development and tests only

TypeScript and Playwright are Apache-2.0. esbuild, Prettier, ws and the
type packages are MIT. [libghostty-vt-node](https://github.com/coder/libghostty-vt-node)
is an MIT engine used by the native probes.

The NetBird relay test compiles `testbench/netbird-relay/server.go` against
NetBird's `signal/` and `relay/` packages, which are **AGPL-3.0**. The
resulting `dist/netbird-lab/lab` binary is a local test server. Never
package or publish it. The browser client imports none of NetBird's AGPL
directories.
