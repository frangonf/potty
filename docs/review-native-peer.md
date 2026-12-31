# Read a browser review API from native Rust

The [private Rust example](../examples/iroh/examples/review-native.rs)
pairs with the [browser HTTP publisher](review-peer.md) over Iroh. It
creates one temporary receiver identity, starts a relay on an ephemeral
IPv4 loopback port and reads one fixed API path from one approved browser
service. Linux and the API run in the publisher's browser. The native
program has no local application listener, shell, file transfer or proxy.

This experiment requires a trusted local browser page that can reach the
local relay over HTTP and WebSocket. A browser policy that blocks loopback
can also block this example. Cross-device use and external relays remain
untested. For an existing local frontend see [the development server
adapter](review-connect.md).

## Run the isolated check

Use the [Nix toolchain](development.md#optional-tools), the locked project
dependencies and Chromium with JSPI. Run `pnpm bench:review-native-peer` for
the combined build and test. To run individual steps, start the repository root on Linux x64,
prepare the private SDK assets and matching Node guest image.

```sh
export PATH="$(nix-build --no-out-link nix/iroh.nix)/bin:$PATH"
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
pnpm build:iroh
mkdir -p .potty-dev
export CARGO_TARGET_DIR="$(mktemp -d "$PWD/.potty-dev/iroh-native-XXXXXXXX")"
cargo test --locked --manifest-path examples/iroh/Cargo.toml --example review-native
cargo build --locked --manifest-path examples/iroh/Cargo.toml --example review-native
node testbench/review-native-peer.ts
```

The first build may need the locked crates. With a complete local Cargo
registry, set `CARGO_NET_OFFLINE=true` to prevent downloads. The test
uses `dist/iroh/potty` unless `POTTY_IROH_ASSETS` specifies a trusted
directory with the matching `iroh.js` and `iroh_bg.wasm`. The build target
can be removed after the check.

The [test](../testbench/review-native-peer.ts) creates a disposable browser
profile and boots the seeded SQLite notes fixture in browser Linux. It
automates both pairing decisions **only for its own synthetic identities**.
It checks two reads of the three notes, an unpaired request, an incorrectly
authorized peer and expiry while input stays open. It waits for the Rust
receiver to consume an actual stream frame before testing publisher
revocation, publisher expiry and native cancellation. Each case uses a
fresh identity and relay. The check never contacts a public relay.

## Pair by hand

Use a trusted local host you control with the browser SDK and compiled
guest running. Choose its exact origin and one reviewed read-only API
path. The final argument is the lifetime in seconds, from 1 through 3600.

```sh
cargo run --locked --manifest-path examples/iroh/Cargo.toml \
  --example review-native -- http://127.0.0.1:5180 /api/notes 120
```

The first JSON event reports `ready`, the full public endpoint `id`,
relay origin, path and absolute `expiresAt` in Unix milliseconds. The
clock is running. Configure the **trusted publisher page** to allow only
that extra HTTP origin and the corresponding `ws://` origin in its
`connect-src`. Keep the application origin and guest offline. The stock
browser-only demo relay continues to require its configured browser
Origin and does not accept a native client.

Supply these details through trusted host configuration. Pin the path
and service independently. Confirm the full public receiver ID with its
owner over an authenticated channel before calling `pair`. The following
snippet assumes the operator has selected `service`, verified
`receiverId` and authorized the exact read.

```ts
import { openServicePeer } from '@potty/session/peer'

const path = '/api/notes'
if (!app.services().includes(service) || service === app.manifest.development)
  throw Error('Choose a compiled guest service')

const publisher = await openServicePeer({
  assets: '/potty/',
  relay: trustedLoopbackRelay,
  role: 'publish',
  access: 'observe',
  expiresAt: Math.min(nativeDeadline, Date.now() + 120_000),
  signal: AbortSignal.any([app.signal, approval.signal]),
  serve(request) {
    if (
      request.method !== 'GET' ||
      request.url !== 'http://localhost' + path ||
      [...request.headers.keys()].length
    )
      throw Error('Outside the approved API')
    return app.fetchGuest(request, service)
  },
})
await publisher.pair(receiverId)
```

1. On the native side, verify the publisher's full 64-digit public
   `publisher.id` independently. Type `pair ` followed by that ID and
   press Enter. Wait for `paired`. A mismatch ends the session.
2. Type `get` once. The receiver reports `body` on the first body frame
   and `response` on completion. It prints status and byte count. For the
   synthetic notes JSON it also reports note count and the guest's claimed
   platform. It never prints remote strings, headers or body contents.
   Wait for completion before requesting another read.
3. Type `stop` to close the receiver and relay, including during a stream.
   Close the publisher separately with `await publisher.close()`. Abort
   the approval on service replacement, withdrawal or logout. Do not rely
   on transport loss alone for timely revocation.

## Scope and limits

- Only the native process's authenticated endpoint can join without an
  Origin. The relay pins the first authenticated browser endpoint at the
  configured Origin. Local processes can forge an Origin or occupy the
  first slot. Never authorize a peer by Origin alone. Check both full
  IDs. Restart with fresh identities after a conflict.
- The receiver uses the minimal Iroh configuration, one private relay,
  no address lookup, no direct IP transport, no port mapping, no DNS
  fallback and no QUIC address discovery. It checks the authenticated
  remote ID, selected relay path and `potty/tcp/1/49190` protocol before
  issuing a request. The number identifies the HTTP exchange. It does
  not select a guest port.
- Use only disposable data. Even GET can have side effects. The receiver
  accepts one exact path below `/api/`, up to 256 ASCII characters,
  without query strings or escapes. It sends no credentials, uploads or
  custom headers and refuses redirects and non-2xx responses.
- At most eight sequential reads are allowed, with ten seconds per read.
  Response metadata is limited to 8 KiB. Each credit permits one frame
  of up to 64 KiB. The receiver accepts up to 128 response frames
  including the terminator and 512 KiB of body data. Incomplete transfers
  fail without replay. A transport failure can take time to detect.
- This example is private. Review [Rust redistribution obligations](../THIRD_PARTY.md#optional-rust-examples)
  before distributing it or hosting browser assets.
