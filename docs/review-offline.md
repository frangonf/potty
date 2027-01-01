# Open a review without a network connection

A trusted operator can prepare a portable copy of the review workspace.
The reviewer needs Node 26 and a compatible browser with WebAssembly JSPI
and service workers. The kit runs from three files. It needs no checkout,
dependency installation, account, publisher or Internet connection.
Keep the `.potty` review separate from the kit.

## Run a trusted kit

1. Obtain the release and the expected SHA-256 of `start.mjs` through a
   trusted channel. Compare the digest **before executing the file**.
   On Linux use `sha256sum start.mjs` in the kit directory. A checksum
   supplied by an untrusted sender cannot establish who built the kit.
2. Keep the three files alone in a directory under your control. Reject
   unexpected files or links. Use a clean browser profile with no ambient
   loopback cookies. Run these commands in the kit directory.

```sh
node start.mjs --verify
node start.mjs
```

3. Open the exact `http://127.0.0.1:<port>/` address printed by Node. Select
   **Open file** and choose a [review artifact](review-artifact.md) up to
   64 MiB. Check the digest, guest commands and memory request. Only use
   disposable test data. Select **Start review** when ready.
4. Use **Live edits** before starting if the kit includes Vite and the
   artifact declares the corresponding development service. For a compiled
   review, the same browser can inspect a terminal, switch services, edit
   selected files and reset the database.
5. Export any changes you want to keep. Select **Stop** and **Stop review**,
   close the workspace tab and press Ctrl+C in the launcher terminal.
   The browser owns the guest. Stopping the file server alone cannot
   terminate a guest already running in a tab.

The launcher listens only on IPv4 loopback, on a fresh operating-system
selected port. Each display uses a new UUID hostname under
`*.localhost` with that same port. Use a browser that resolves these names
to loopback and allows service workers in the embedded display. Check
local proxy bypass settings if the workspace opens but the display cannot
connect. Do not bind the launcher to a LAN, expose it through a proxy or
reuse an existing display origin.

## Prepare a kit

Use a trusted Potty checkout and the [pinned development tools](development.md).
Build only from reviewed sources. Keep PR-controlled inputs, credentials
and project build outputs out of this release step. The operator must
review [distribution obligations](../THIRD_PARTY.md#branch-preview-example)
and authorize the recipient before transferring the workspace and runtime
images. The kit includes the product notices and installed SDK notices.
Provide any additionally required sources and notices separately.

```sh
pnpm build:sdk
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
node packaging/review-offline.mjs --out dist/review-kit
```

The short form is `pnpm build:review-offline --out dist/review-kit`.
The default kit runs Node reviews. To include FastAPI and Vite too, choose
a fresh output name and add the two optional images.

```sh
export POTTY_FASTAPI_BASE="$(nix-build --no-out-link nix/branch.nix --argstr backend fastapi)"
export POTTY_VITE_BASE="$(nix-build --no-out-link nix/review-vite.nix)"
node packaging/review-offline.mjs --out dist/review-kit-full --fastapi --vite
```

The [builder](../packaging/review-offline.mjs) uses the normal product
installer and published SDK entry points in a fresh staging directory.
It verifies the complete installation before moving it into a new release
directory. Its JSON result includes the runtime names, total asset bytes
and `launcherSha256`. Preserve the exact bytes when copying.

| File            | Purpose                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------- |
| `start.mjs`     | Standalone launcher using Node built-ins. Pins the manifest's SHA-256.                            |
| `manifest.json` | Versioned list of installed assets, byte offsets, lengths, SHA-256 digests and response policies. |
| `assets.bin`    | Trusted host and display assets, license notices and read-only Linux images.                      |

The kit contains no sample workload. Build the actual review separately
using the [review CLI](review-cli.md) or an unprivileged [CI build](review-ci.md).
Distribute the resulting file through an authorized channel. A local file
has no remote access check or expiry, even if its contents originated in
a private repository.

## What stays local

The [launcher](../packaging/review-offline-start.mjs) verifies the manifest
and every payload before listening. It keeps executable assets in memory
and reads runtime blocks from one open file. It accepts only the exact byte
ranges in the verified disk plan and checks each digest before sending
the bytes. HTTP requests never select filesystem paths. The launcher
accepts GET and HEAD for the installed inventory, rejects credentials
and disables HTTP caching. Displays ignore cookies, which an application
can set on its own display. Other processes on the same machine can read
the installed runtime assets while the server is running.

The selected review and SQLite writes remain in the browser. The kit
has no upload, hosted review, pairing, relay or private gateway endpoint.
The SDK can retain verified public WASM and runtime blocks in browser
Cache Storage. This is scoped to the loopback origin, including its port.
A display can also use its own browser storage. Clear the dedicated profile
after use if persistence is unwanted. Treat code and exports from a review
as untrusted.

## Reproduce the checks

From the same prepared checkout, run either command. Use the installed
Playwright headless shell or set `CHROME` to a compatible executable.

```sh
node testbench/review-offline.ts
node testbench/review-offline.ts --vite --fastapi
```

The [test](../testbench/review-offline.ts) copies the kit, removes the
original and starts the copy with Node filesystem access restricted to that
directory. It checks corrupt and linked files, runtime verification after
startup, host and route denials, and cache contents. Chromium opens a
synthetic file, edits SQLite, resets the guest and releases its workers
and displays. The optional checks start FastAPI and edit a React component
from the Linux terminal while preserving an unsaved draft through Vite HMR.
