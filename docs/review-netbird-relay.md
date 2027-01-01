# A private review over the NetBird relay

The [acceptance test](../testbench/review-netbird-relay.ts) sends an
application request from an isolated browser preview through the review
gateway to a second NetBird WASM peer. Run this experiment locally with
synthetic data. It requires no tenant, personal VPN configuration or host
network changes.

## Reproduce

Start in the [development shell](development.md) at the repository root
with the locked workspace installed. Use the supported Chromium headless
shell or point `CHROME` to a compatible executable. The build downloads
pinned sources and uses Go 1.26.12, Git, Nix and OpenSSL. The script builds
the SDK first since rebuilding it clears generated package assets.

```sh
mkdir -p .potty-dev
export TMPDIR="$(mktemp -d "$PWD/.potty-dev/relay-build-XXXXXX")"
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
PATH="$(nix-build --no-out-link nix/review-web.nix)/bin:$PATH" pnpm bench:review-netbird
```

With the generated files in place, repeat just
`node testbench/review-netbird-relay.ts` with OpenSSL on your path. The
test starts loopback listeners and two fresh Chromium processes. It
removes its own temporary site, certificates and profiles on exit. The
build scratch directory can be discarded after testing.

Keep the build private. The [Go test server](../testbench/netbird-relay/server.go)
links NetBird's AGPL-3.0 relay and signal packages. Never package or
publish `dist/netbird-lab`. The client and guest have separate
[source and notice requirements](../THIRD_PARTY.md).

## What runs

1. A synthetic HTTPS installation serves a private PR and its isolated
   display on different sites. A fresh reviewer session can start an
   offline ARM64 Linux guest. Its Node service returns
   `Local guest · linux arm64` for `/payload`. The approved-service picker
   alone opens no application socket to the target.
2. The reviewer grants **mesh-sample** in **Connect → Approved services**.
   The gateway binds the grant to the private review, reviewer and
   `api` service. The rule allows read-only requests under `/payload`,
   one concurrent request, five calls, a 4 MiB download, a 30-second
   request deadline and a 60-second grant.
3. The [test broker](../testbench/review-netbird-relay-broker.ts) connects
   the gateway's borrowed socket interface to a separate trusted
   Chromium process over Playwright's local control pipe. It limits the
   destination to TCP `100.99.0.2:8080`, checks for an exact
   `GET /payload` and rejects cookies, authorization and gateway headers.
   Both endpoints run in WASM workers in this trusted process. Disposable
   setup values work only with the synthetic management service. The
   review page, display, artifact and Linux guest never enroll.
4. Both peers register and synchronize through the loopback management
   fixture. The real signal and relay servers carry the NetBird session.
   The [target](../testbench/netbird-relay/target.go) writes 128 blocks
   of 32 KiB. The display checks the size and every byte of the result.
   Attempts to read `/other` and post to `/payload` produce no new dials.
5. On each of two subsequent transfers the broker pauses consumption
   after reading at least 64 KiB from the target. The reviewer revokes
   the first grant in the UI. After fresh approval, the gateway
   administrator withdraws the reviewer's access during the next request.
   Each event must abort the pending read, close the socket to further
   SDK reads with `CLOSED` and return the page to local Linux.
   The offer disappears after administrative
   withdrawal. The peers stay connected until test teardown.

## Read the result

The JSON report includes `peers`, `relayConnections` and `relayBytes`.
The last value counts received WebSocket frame payload bytes on both
`/relay` connections after synchronization. It includes transport overhead
and traffic from the interrupted transfers. Even before either interruption
the relay must have carried at least 4,194,304 bytes. The separate
`bytes` field counts the application body that the display verified.
`interruptedWireBytes` counts HTTP bytes read by the broker for each
partial response, including headers. These totals vary with buffering.
Success requires both revocations, zero active requests, zero grants
and no review workers after **Stop review**.

The management, login and approval fixtures are synthetic. This test
exercises a real relayed data path and gateway cancellation. It does
not verify hosted provisioning, changes to a live ACL, private routes,
firewall convergence or production authentication. The Playwright broker
exists only for testing. See the [operator rehearsal](review-netbird.md)
for the separate policy lifecycle.
