# Attach an approved HTTP API to a review

This optional gateway replaces one named service in a running browser
review. It can reach an HTTP service through a dedicated NetBird peer or
an operator-pinned public HTTPS API. The reviewer chooses an offer in the
trusted host. The untrusted frontend can call the approved paths and read
the replies. It receives no network client, proxy key, setup key, login
session or authorization handle. The guest remains offline.

Treat the frontend as a potential recipient of **all data returned by the
service**. Even GET can have side effects. Use dedicated APIs with synthetic
data. Keep admin endpoints, production systems, forward proxies, arbitrary
URL fetchers and credential-bearing replies out of policy. The gateway
cannot determine whether a backend performs additional operations.

## Trusted deployment

Run the gateway on operator infrastructure independently of the ephemeral
build runner. Use Node 26 with the project's locked dependencies. Keep a
single instance per private store. It checks the immutable review ID in the
[private publication store](review-ci.md#private-service) at approval and
during use. Keep the service disabled when these controls are unavailable.

For a concrete TLS setup, see the [Nginx authentication proxy](review-nginx-private.md).
The proxy obtains the reviewer identity from a trusted session validator
on every call. It rejects identity headers sent in place of that session.

1. Copy the [inert policy template](../examples/review-gateway/policy.json)
   to a protected operator directory. Replace the dummy review ID with
   the complete metadata digest and set the service name from that review.
   Give each destination a unique display ID. Specify exact authenticated
   reviewer IDs. Never load policy from a PR or authorize a branch name.
2. Set `POTTY_STORE` and `POTTY_REPOSITORY` as for private delivery,
   `POTTY_POLICY` to the operator policy path and `POTTY_PROXY_KEY`
   to a separate random 32-byte value encoded as 64 lowercase hex
   characters. Supply this key only to the gateway and the trusted
   authentication proxy. Never use a publication or read credential.
3. For a native NetBird peer, configure the isolated routing described
   below before setting `POTTY_NETBIRD_IP` and `POTTY_NETBIRD_DEVICE`.
   Without a mesh provider the gateway omits NetBird offers.
4. Run `node services/review-gateway/server.ts`. It binds 127.0.0.1
   on port 8792 unless `PORT` overrides it. The operator owns the process.
   Terminating it cancels live grants. Restart with a reviewed replacement
   policy to change permissions. Approvals never survive restart.
5. On the trusted HTTPS host, require an authenticated and authorized
   reviewer for every POST to `/review-gateway/list`, `/review-gateway/open`,
   `/review-gateway/call` and `/review-gateway/close`. Preserve the exact
   Host, Origin and Sec-Fetch-Site headers. Reject cross-site requests.
   Strip cookies and client-supplied identity and Authorization headers
   after authentication. Set `X-Potty-Reviewer` from the validated identity
   and Authorization to `Bearer <POTTY_PROXY_KEY>` before forwarding.
   Preserve the SDK's other `X-Potty-*` headers. Forward a bounded body
   with Content-Length. Disable retries, redirects, CORS, caching and
   response buffering. Keep credentials, paths, grant headers and payloads
   out of access logs. Rate-limit the control endpoints as well as calls.
6. Propagate downstream disconnects immediately to the gateway. The review
   workspace requests a monitored grant with `X-Potty-Monitor: yes`.
   Forward the initial byte and 10-second pulses of that open response
   immediately. Disable response compression for this route and allow
   long responses. Prefer HTTP/2 from browsers to the proxy so monitored
   grants do not consume the browser's HTTP/1.1 connections.

The native service logs the reviewer, review ID, operator service ID and
opened, call or closed event. Protect and retain those audit records
according to organization policy. The programmatic
[server](../services/review-gateway/server.ts) accepts an audit callback
and exposes aggregate counters. An operator can call
`gateway.revoke(reviewId, reviewer)` to interrupt existing calls and
remove that permission for this process. Omit the reviewer to withdraw
the whole review. Persist the policy change before a future restart.

## Destination policy

| Target kind | Operator configuration                                                               |
| ----------- | ------------------------------------------------------------------------------------ |
| `netbird`   | One canonical peer IPv4 in 100.64.0.0/10 and a TCP port. HTTP travels over the mesh. |
| `https`     | One exact DNS hostname, a fixed public IPv4 address and TCP port 443.                |

A separate [public HTTPS profile](review-internet.md) lets authorized
Linux code choose up to eight sites. It requires a dedicated gateway
without a mesh provider and an additional approval. It cannot replace a
frontend service.

The pinned HTTPS transport connects directly to the selected address, uses the
approved name for Host and TLS verification and never resolves a name
from a request. Review [special-purpose IPv4 blocks](https://www.iana.org/assignments/iana-ipv4-special-registry/)
and the gateway's actual network routes. Firewall outbound connections
to the exact authorized addresses and ports. IP classification cannot
establish where an organization routes traffic.

For the native mesh provider, use a dedicated network namespace or host
with an enrolled peer. Restrict its egress so the approved peer addresses
can leave **only** on the NetBird interface. Deny access to other peers,
host services and fallback routes even if the device disappears.
The gateway checks the configured interface and binds its source address
on each new request. Binding an address alone cannot enforce routing or
verify NetBird management health. Test the effective routes and policy
on a separately approved network before relying on native mode.

A trusted integration can instead supply a connected client implementing
the [private-service interface](review-connect.md#an-approved-netbird-service)
to `createReviewGateway({netbird, ...})`. It borrows that client and
checks management status and synchronization on calls. Reported loss
of access stops the grant. The existing browser client needs a browser
runtime. The Node command uses the native interface.

### Temporary management policy

A trusted operator can [prepare a short-lived NetBird policy](review-netbird.md)
for two pre-enrolled peers in an isolated account. The experimental helper
checks the existing peers and access rules, persists a recovery receipt before
enabling access, and verifies policy removal on shutdown. Require an
independent firewall deadline. The helper is tested with a synthetic
management API. It runs outside both the browser and the PR build.

### Optional provisioning rehearsal

The [plan helper](../services/review-gateway/provision.ts) is inert.
`provisionPlan(policy, destinationId, reviewExpiresAt)` produces an
enrollment and teardown checklist. `checkPlan(plan, observation)` checks
an independently supplied effective policy. No function creates a real
peer, requests a setup key, changes routes or calls a management API.

Review [NetBird access policies](https://docs.netbird.io/manage/access-control)
for inherited access, including broad default policies, before enabling a
dedicated peer group. Require one outbound TCP rule for the chosen peer.
A trusted provisioning job may deliver a short-lived one-off enrollment
key to the gateway's secret manager. Keep that job, identity and its logs
isolated from untrusted builds. [Revoking a setup key](https://docs.netbird.io/manage/peers/register-machines-using-setup-keys)
leaves enrolled peers connected. Explicitly revoke grants, remove the
rule, decommission the peer and remove the temporary group on expiry.
Recheck cleanup separately after interrupted provisioning.

## Trusted browser SDK

```ts
import {
  listGatewayServices,
  openGatewayService,
} from '@potty/network/review-gateway'

const offers = await listGatewayServices(reviewId, { signal: env.signal })
// Display only offers for this exact environment. Wait for reviewer approval.
// Keep the original selected object and separately confirm write access.
const selected = offers.find((offer) => offer.id === approvedId)
if (!selected || !env.services().includes(selected.service))
  throw Error('Choose an approved service')
const link = await openGatewayService(reviewId, selected, {
  signal: env.signal,
  monitor: true,
  allowWrites: false,
})
try {
  env.connect(selected.service, link.fetch, link)
  await waitForDisconnect(link.signal)
} finally {
  await link.close()
}
```

The host supplies the selection and disconnect UI. Each grant accepts
the environment's synthetic `http://localhost/path` requests only.
GET and HEAD are available. POST, PUT, PATCH and DELETE require both
administrative permission and explicit approval. The service prefix
matches whole segments. Paths reject encoded characters, double or
trailing slashes, dot segments and backslashes. Queries accept simple
ASCII keys and values. The gateway transports status, content type and
body. It drops cookies, arbitrary headers and redirects.

Each policy sets a timeout, upload and streamed download budgets, maximum
calls per grant and concurrent calls across its grants. Up to 16 calls
can wait for a slot, each for at most the service timeout. The ceiling is
one hour or review expiry, whichever comes first. The gateway accepts
128 grants and eight active transfers overall. A reset or abort cancels
browser work immediately and attempts a single revocation. Await
`link.close()` for confirmation. A lost connection can leave the server
grant until expiry. With `monitor: true`, the gateway closes a grant when
the open response disconnects and the browser invalidates the grant when
the response ends. The SDK rejects a missing initial pulse after 10 seconds
and ends access after 35 seconds without a pulse. A proxy that conceals
a disconnected client can still delay remote cleanup. The gateway checks
withdrawal before each operation regardless of transport. Delivered writes
can remain effective. Check the result before attempting another write.

## Synthetic checks

```sh
node --test testbench/review-gateway.test.ts
node testbench/review-gateway-browser.ts
pnpm bench:review-authority
```

The browser check needs Chromium and the OpenSSL command. It generates an
ephemeral test certificate and runs an isolated loopback login proxy.
The tests use fake NetBird sockets, HTTPS responses and effective policy
observations. They do not enroll peers, contact a public or private API,
inspect personal routes, or validate a production identity provider.

For real relayed traffic on loopback, run the
[NetBird integration test](review-netbird-relay.md). It exercises a
private review against a dedicated pair of WASM peers, checks every byte
of a 4 MiB download and interrupts two further transfers through the
reviewer and administrator controls.
