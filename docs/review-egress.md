# A restricted outbound API for review guests

A reviewer can grant Linux processes read access to **one** approved
public HTTPS endpoint. This is separate from attaching an application
service to the frontend. Every process in that guest can use the grant,
including PR code. Leave the guest offline when external access is
unnecessary.

```text
Linux GET http://weather.egress.invalid/public/value
  → synthetic HTTP handler in the review worker
  → private message channel to the trusted browser host
  → authenticated same-origin review gateway
  → operator-pinned public IPv4 over verified HTTPS
```

The HTTP name exists only inside this device. The guest cannot supply
an upstream hostname, IP address, port, request headers, cookies, login
or transport. The host owns the authorization and approves a particular
review metadata digest and artifact digest. The gateway independently
checks the authenticated reviewer, grant, review, method, prefix, limits
and expiry on requests. The upstream sees the approved path and query.

**A read grant is still a data channel.** A guest can encode source code or
other data in a URL, and an API can have side effects on GET. Use a
dedicated, reviewed destination with synthetic data. Reject APIs that
act as proxies, fetch arbitrary URLs, return sensitive data or perform
writes. Keep credentials and shared workspaces outside the guest.

## Operator policy

Deploy the [authenticated review gateway](review-gateway.md) with its
access controls, private publication store, logging and egress firewall.
Use a dedicated rule with the following fields in addition to the normal
reviewer, review, timeout and transfer limits.

| Field         | Example   | Meaning                                                            |
| ------------- | --------- | ------------------------------------------------------------------ |
| `id`          | `weather` | Administrative name used in the guest alias                        |
| `service`     | `egress`  | Reserve this policy label for Linux outbound access                |
| `target.kind` | `https`   | Public HTTPS, operator-selected hostname and pinned IPv4, port 443 |
| `path`        | `/public` | Exact path or descendants on segment boundaries                    |
| `allowWrites` | `false`   | Required for an outbound offer                                     |
| `ttlSeconds`  | `300`     | Maximum five minutes for this example, capped by review expiry     |

The special service label needs no corresponding application in a PR
manifest. Exclude it from frontend connection pickers. Use clear IDs and
describe each destination to reviewers. Keep private routes and write
grants in their own policies. The operator must independently ensure
that a public address is actually routed outside the organization.
Network policy, the host and the SDK must all be trusted.

## Browser host

The owner explicitly opts in when creating the environment, before
starting it. The device starts with no destination. Open a grant only
after the reviewer chooses an offer and approves access. Use the same
SDK instance for listing and opening. Preserve the selected offer
object. A copy cannot inherit its authority.

```ts
import { createEnvironment } from '@potty/session/environment'
import { listReviewEgress, openReviewEgress } from '@potty/session/egress'

const env = createEnvironment({ artifact, disk, egress: true })
await env.start()
const signal = env.signal
const offers = await listReviewEgress(reviewId, { signal })
const selected = await chooseAndApprove(offers)
if (selected) {
  const grant = await openReviewEgress(reviewId, selected, {
    signal,
    monitor: true,
  })
  try {
    await env.attachEgress(grant)
    await showDisconnectUntilClosed(grant)
  } finally {
    await grant.close()
  }
}
```

The host supplies the selection, status, disconnect and environment
disposal UI. Show the synthetic name, path and expiry while access is
active. Stop and revoke on a lost generation. The grant's message port
can be transferred once. The trusted owner keeps the gateway ticket.
The worker, guest and preview content receive no reviewer credentials.

The guest can now use a plain HTTP client with the displayed alias, for
example `wget -qO- http://weather.egress.invalid/public/value`. Only
GET and HEAD are accepted. Use HTTP/1.0 or HTTP/1.1 with the exact Host
header. Each connection carries one request. The 8 KiB request head
must use an origin-form path. Encoded paths, dot segments, bodies,
upgrades and ambiguous host headers are rejected. Queries accept simple
ASCII keys and values. Responses contain the approved status, content
type and body. Redirects fail closed.

## Boundaries and lifecycle

The pinned Unkernel (`0.3.0-261211-8c60aa6`) provides `fetchRoutes`
with an optional inner backend. This device installs no inner backend.
There is no host DNS, ping, UDP, general TCP, Wisp, VPN or Internet
fallback. The existing internet demo inspects TLS ClientHello names.
That inspection cannot enforce HTTP paths or verify the upstream on
behalf of untrusted guest code. The restricted profile keeps TLS and
address selection in the trusted gateway. The optional [public HTTPS
profile](review-internet.md) requires its own gateway policy, separate
reviewer consent and a live authorization stream.

The worker accepts four connections with a 30-second deadline each.
The gateway can impose tighter bounds. It audits opening, calls and
closing without recording queries or payloads. Revocation interrupts
current replies. The workspace uses the gateway's monitored response
to close access when the owner disconnects. Without monitoring, an idle
browser can remain unaware of withdrawal until the next call or expiry. Await the grant's
close operation for remote confirmation. Already delivered requests
and response bytes cannot be recalled.

Use an independent network device for each opted-in guest. Revoke on
restart, reset and disposal. Keep grants out of forks and snapshots.
A network device affects snapshot compatibility, and live message
ports and external requests cannot be restored. Reset these guests
by booting a fresh environment with an empty device. The verified
read-only [startup pack](review-warm.md) can still be used.

## Reproduce the synthetic checks

```sh
node --test testbench/review-egress.test.ts
export POTTY_BRANCH_BASE=$(nix-build --no-out-link nix/branch.nix)
node testbench/review-egress-linux.ts
```

The first suite checks the broker, port transfer, path and header
filtering, bounded connections, expiry and cancellation in both
directions. The Linux probe boots the pinned Node image, checks denied
DNS before approval, performs a successful GET, checks blocked paths,
methods and names, then revokes during an active response and checks
for cleanup. It uses the real gateway with synthetic identity and an
in-memory HTTPS destination. Only its temporary loopback proxy opens
a host socket. The checks do not contact a public or private API or
exercise an organization login.
