# Portable Node runtime experiment

> The [current runtime input](#current-runtime-input) is maintained. The dated results are historical evidence. See the [platform guide](platform.md) for current packaging and open checks.

## Result

Follow-up: the [guarded host diagnostic](history/obsidian-local-dev.md#recorded-real-obsidian-result) passed inside Obsidian on 2026-11-06.
The current [session manager](history/session-prototype.md) has separate headless test results.
It was later deployed to the approved synthetic vault; live reconnect acceptance remains open.
The [standalone plugin handoff](history/phase-1-testing.md) adds relocated headless package verification.
Neither experiment establishes clean-machine release installation or app-restart persistence.

On 2026-11-06, the existing PTY/Ghostty probe and all nine probe tests passed with
an official Node binary included in a relocated package. The test used macOS
27.0.1 arm64, the same host and native dependency versions as the
[first feasibility report](history/feasibility.md).

The runtime was Node 26.13.0 from `nodejs.org`, not the Nix build. The extracted
package ran with `PATH=/usr/bin:/bin`, network access denied, and reads under
`/nix` denied. The process reported its executable inside the relocated package.
No separate Node installation, package installation, or compilation was used
during that run. The shell returned 26 bytes as Buffers; Ghostty produced the
expected `Potty café 界` line and bold first cell.

This establishes a **standalone runtime candidate on this machine**. It does not
establish Obsidian renderer launch, session persistence, clean-machine installation,
Gatekeeper acceptance of a downloaded Potty package, or support for another OS.
The installed Obsidian `RunAsNode` fuse remains disabled and unchanged.

## Current runtime input

Use official Node 26.15.1. Rebuild packages containing earlier Node 26
versions and restart their managers after saving work. See the
[Node security advisory](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability).
On 2026-12-26 the checksum signature verified with the keyring below and
signer fingerprint `890C08DB8579162FEE0DF9DB8BEAB4DFCF555EF4`.
Both archives matched the signed list.

| Target       | Archive SHA-256                                                    | `bin/node` SHA-256                                                 |
| ------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| darwin-arm64 | `61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515` | `7bc30ef77e903a8c55b5a37593066215598f18069d0f054d4b90db5011749470` |
| linux-x64    | `1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd` | `6ed25b3b5f44fc7cc4802bd4e71535b0a55a0b693f4d60c7f134b0ee06042a33` |

Both LICENSE files have SHA-256
`1566d3e45ef9276ddbf693d9eb7e4fa60d25261c13f9feebb800158294d88cc8`.
The measurements below are from 26.13.0.

## Provenance and observations

| Item                          | Observed value                                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Runtime archive               | `node-v26.13.0-darwin-arm64.tar.gz`                                                                            |
| Release URL                   | `https://nodejs.org/dist/v26.13.0/`                                                                            |
| Archive SHA-256               | `d38bd5e5a2ddce6bbb5ce45e46e208337da4d51fffe611e567fd32073d6439f6`                                             |
| Extracted `bin/node` SHA-256  | `533bd644c5ae0e0ea3a80e433aad16b817447ccba1e1eea701875eac80cb75d4`                                             |
| Node LICENSE SHA-256          | `8e603aa87c70d36e497004f0dec63111511cb61b7d65ace12e10ea791599286c`                                             |
| Release keyring revision      | `nodejs/release-keys` commit `481637f813e912c4aa3622d7964ab426c97b8e8d`                                        |
| Checksum signature            | Good signature from Richard Lau, fingerprint `C82FA3AE1CBEDC6BE46B9360C43CEC45C17AB93C`                        |
| Runtime ABI                   | Node 26.13.0, module ABI 147, Node-API 10                                                                      |
| macOS code signature          | `codesign --verify --strict` passed; Node.js Foundation, team `HX7739G8FX`                                     |
| Dynamic library inspection    | Node, both native addons, and `spawn-helper` referenced only system libraries/frameworks on this target        |
| Isolation check               | Attempts to read the Nix Node binary and connect to loopback both failed with `EPERM` under the sandbox policy |
| Unpruned experimental package | About 168 MiB extracted, 51 MiB compressed; not a release size target                                          |

The runtime binary and its complete LICENSE were copied unchanged. The dependency
licenses remained in the deployed `node_modules`. The package did not include
npm, Node headers, or a runtime downloader. No binary or generated archive was
added to the repository or published.

The official archive checksum was verified against the signed checksum document
before extraction. The release keyring was fetched over HTTPS at the recorded
revision, following [Node's verification procedure](https://github.com/nodejs/node/blob/v26.13.0/README.md#verifying-binaries).
That keyring retrieval is a trust assumption, not an independent identity check.

## Reproduce

These are **maintainer-run packaging commands**, not product installation code.
They explicitly download an official runtime and verification material. End-user
or plugin-side dependency downloads remain out of scope.

Run from the repository root inside `devenv shell`. GnuPG is supplied by the pinned
Nix environment. The packaging step uses the same locked workspace dependencies
as development. The runtime version below is an experiment input, not a second
development toolchain authority.

### Verify and extract the official archive

```sh
set -eu
work=$(mktemp -d /tmp/potty-portable.XXXXXX)
version=v26.15.1
archive=node-$version-darwin-arm64.tar.gz
base=https://nodejs.org/dist/$version
key_revision=481637f813e912c4aa3622d7964ab426c97b8e8d

curl --fail --location --proto '=https' --tlsv1.2 \
  "$base/$archive" -o "$work/$archive"
curl --fail --location --proto '=https' --tlsv1.2 \
  "$base/SHASUMS256.txt.asc" -o "$work/SHASUMS256.txt.asc"
curl --fail --location --proto '=https' --tlsv1.2 \
  "https://raw.githubusercontent.com/nodejs/release-keys/$key_revision/gpg/pubring.kbx" \
  -o "$work/nodejs-keyring.kbx"

gpgv --keyring "$work/nodejs-keyring.kbx" \
  --output "$work/SHASUMS256.txt" < "$work/SHASUMS256.txt.asc"
(cd "$work" && grep " $archive\$" SHASUMS256.txt | shasum --algorithm 256 --check)
tar -xzf "$work/$archive" -C "$work"
```

Stop if signature verification or checksum verification fails. The `gpgv` command
reads the clear-signed document from stdin and writes its verified payload. Do not
replace it with a comparison against an unverified checksum file.

### Package and relocate

```sh
pnpm install --frozen-lockfile
pnpm --filter @potty/sidecar deploy --prod "$work/package"
mkdir "$work/package/runtime"
cp "$work/node-$version-darwin-arm64/bin/node" "$work/package/runtime/node"
cp "$work/node-$version-darwin-arm64/LICENSE" "$work/package/runtime/LICENSE"
cp "$work/SHASUMS256.txt.asc" "$work/package/runtime/SHASUMS256.txt.asc"

tar -czf "$work/potty-probe-darwin-arm64.tar.gz" -C "$work/package" .
shasum --algorithm 256 "$work/potty-probe-darwin-arm64.tar.gz"
mkdir "$work/relocated package"
tar -xzf "$work/potty-probe-darwin-arm64.tar.gz" -C "$work/relocated package"
```

When dependency contents and supply-chain metadata are cached, `deploy --offline`
can replace the online deploy above. The measured run used offline deploy. Keep
optional dependencies and native helper files. Do not replace the official Node
binary with a copy from `/nix/store`.

### Run with no external Node, network, or Nix reads

These isolation commands are macOS-specific. The directory name includes a space
to exercise executable and module paths without shell-string interpolation.

```sh
policy='(version 1)(allow default)(deny network*)(deny file-read* (subpath "/nix"))'
(
  cd "$work/relocated package"
  env -i PATH=/usr/bin:/bin /usr/bin/sandbox-exec -p "$policy" \
    ./runtime/node probes/runtime.mjs > "$work/portable-native-report.json"
  env -i PATH=/usr/bin:/bin /usr/bin/sandbox-exec -p "$policy" \
    ./runtime/node --test probes/wasm.test.mjs probes/runtime.test.mjs \
      probes/pty.test.mjs probes/run.test.mjs
)
```

Expected results: the native report has `ok: true` and an executable path ending
in `relocated package/runtime/node`; all tests in the four selected files pass.
The original experiment ran nine tests; the selected suite now also includes
engine and PTY input/resize checks. This reuses the existing behavioral assertions
rather than introducing another smoke test with weaker expectations.

Run `pnpm test` from the source repository separately for the full suite.
`probes/session.test.mjs` depends on the repository-level `testbench/fixture.mjs`
and its synthetic fixture data, which are absent from the deployed sidecar package.
It is intentionally excluded from the relocated command above. Do not use a
`probes/*.test.mjs` glob in that package.

Retain the report and archive checksum with the experimental package.
The sandbox is a verification tool here, not Potty's runtime security policy.
It does not prevent access to the user's home or vault: `allow default` permits
other filesystem operations. Follow [test isolation](testing-safety.md) for strict
real-setup protection; do not reuse this policy as an Obsidian isolation boundary.

Optional inspection commands used for this experiment:

```sh
codesign --verify --strict --verbose=2 "$work/relocated package/runtime/node"
otool -L "$work/relocated package/runtime/node"
```

## Decision and next checks

Keep this official standalone runtime as the prototype launch path.
The guarded host-launch test passed.
This path avoids the disabled `RunAsNode` fuse without changes to Obsidian's security settings.
No alternative engine or development toolchain is needed.

The checks below remain release requirements.
The host-launch portion of item 1 has local test evidence.
It does not establish guest isolation or clean-machine installation.

Before selecting it for a release:

1. Follow [test isolation](testing-safety.md): use an approved disposable macOS VM
   or separate test machine with synthetic data and no host-data/control bridges.
   Test launching the packaged binary from the guest Obsidian host adapter.
   A disposable vault in the real application is not sufficient.
2. Test a detached PTY/session across client disconnect and reconnect, then actual
   guest Obsidian quit/restart. Test guest-local CLI routing where applicable.
   Neovim is out of scope. A successful short-lived probe is not persistence evidence.
3. Test download quarantine, code-signing/notarization requirements, and offline
   installation on a clean machine. Record the supported macOS version range.
4. Review redistribution licenses and select how bundled Node security updates
   reach users. Keep manual installation explicit; do not add silent downloads.
5. Investigate the engine input and terminal-reply API gaps from the first report.

The experimental archives remain temporary local files. Nix still controls the
development tool versions; `pnpm-lock.yaml` still controls JavaScript dependencies.
