# Give a review temporary access to public HTTPS sites

Keep reviews offline by default. When you know the service an application
needs, prefer [one pinned endpoint](review-egress.md). This additional
profile lets **any process in the selected Linux guest choose public
hostnames**. It supports credential-free GET and HEAD requests through a
trusted gateway. There is no general IP connection, browser proxy or
route to an existing VPN.

**Treat every byte in the guest as potentially public during this grant.**
Code can send data in DNS names, paths, request timing and query strings.
GET can also trigger changes at a destination. Use synthetic data with
code approved for internet access. Do not combine a public grant with
sensitive files, services or private development data.

## Use it

A trusted operator has to enable the profile independently of the PR.
Select **Prepare restricted guest networking** before starting the private
review. Linux starts with no destination. Open **Connect → Guest outbound**
and choose the option marked **Public HTTPS**. Confirm that the code may
choose destinations. The approval is cleared if you go back or pick another
option.

For a rule named `web`, the guest uses this address shape.

```text
http://web.egress.invalid/https/<public-hostname>/<path>
```

The guest sends plain HTTP to a synthetic device. The gateway makes a
verified HTTPS request on port 443. A hostname without a following path
selects `/`. Use simple ASCII path segments and queries as in the
[restricted request format](review-egress.md#browser-host). Percent
escapes, user information, literal IPs, ports, uploads, credentials,
redirects and upgrades are unavailable.

Select **Public HTTPS on** to see a request count and the first eight
requested names, including denials. Use **Revoke** to close the route
and interrupt requests. The display is short-lived and excludes paths
and queries. A destination can already have received a request. Reset,
restart, disposal, loss of the monitored grant and expiry all end access.
Forks start offline.

## Operator controls

Use the [authenticated gateway](review-gateway.md#trusted-deployment)
on a dedicated host or network namespace. The gateway refuses internet
rules with an overlay client, a native overlay binding or NetBird rules.
It also refuses to start with an internet rule and no operator profile.

1. Restrict outbound traffic independently at the firewall. Allow only an
   approved public recursive DNS resolver and TCP 443 to public addresses.
   Deny local services, metadata services, private routes, management
   interfaces, proxies, translated routes and all organizational ranges,
   including public addresses used internally. Keep the resolver separate
   from private DNS. Avoid recording untrusted names, URLs or content.
2. Set `POTTY_PUBLIC_INTERNET` to an operator-owned JSON file with exactly
   three fields. Use `resolver` for one public IPv4 resolver address,
   `excludeNetworks` for an array of canonical IPv4 CIDRs such as a
   management subnet, and `excludeDomains` for an array of lower-case
   names whose subdomains must also be blocked. Explicitly inventory
   the deployment's sensitive names, addresses, public NATs and DNS aliases.
   Both arrays accept at most 256 entries. No host configuration comes
   from a PR.
3. Add a service to the operator's policy for an exact private review ID
   and authenticated reviewer. Replace the inert ID and user in this
   example. The example uses the maximum permitted three minutes.

```json
{
  "id": "web",
  "service": "egress",
  "review": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "users": ["test-reviewer"],
  "target": { "kind": "internet" },
  "path": "/https",
  "allowWrites": false,
  "ttlSeconds": 180,
  "maxActive": 2,
  "maxCalls": 32,
  "timeoutMs": 10000,
  "maxUpload": 1,
  "maxDownload": 1048576
}
```

This profile caps access at two concurrent requests per rule, 64 calls
per grant, 15 seconds per request and 8 MiB per reply. The common schema
requires a positive upload budget. Use 1 here. Both allowed methods
reject any request body. Apply independent aggregate rate limits to the
authentication proxy, including repeated grant creation.

The [adapter](../services/review-gateway/internet.ts) accepts up to eight
distinct public names per grant, counting failed lookups. A later request
can retry a failed lookup, but not an answer the policy rejected. A dedicated
[Node resolver](https://nodejs.org/api/dns.html#class-dnspromisesresolver)
queries absolute names for IPv4 addresses. Every returned address must
pass the exclusions. The gateway pins the first address for that grant,
uses the requested name for Host and TLS verification and never retries
another address. A separate grant starts with no pins.

The filter uses the [IANA special-purpose IPv4 registry](https://www.iana.org/assignments/iana-ipv4-special-registry/)
and blocks local and [special-use names](https://www.iana.org/assignments/special-use-domain-names/).
It also excludes [Azure's platform address](https://learn.microsoft.com/en-us/azure/virtual-network/what-is-ip-address-168-63-129-16).
Address classification cannot establish how the operator routes traffic.
Review the deployment separately before enabling the profile.

## Embedding

Use the same [environment and grant lifecycle](review-egress.md#browser-host).
The public offer has `internet: true`. The trusted host must separately
obtain confirmation and keep monitoring enabled.

```ts
if (offer.internet && (await confirmInternetAccess(offer))) {
  const grant = await openReviewEgress(reviewId, offer, {
    signal: env.signal,
    monitor: true,
    allowInternet: true,
  })
  try {
    await env.attachEgress(grant)
    await showRevokeControl(grant)
  } finally {
    await grant.close()
  }
}
```

Treat `grant.requestedHosts` as untrusted text. The value is a copy.
The proxy must preserve the explicit approval header
`X-Potty-Internet: public-https` and the monitor stream. The
[private Nginx configuration](review-nginx-private.md) does both.

## Verify without external traffic

```sh
node --test testbench/review-internet.test.ts testbench/review-gateway.test.ts
pnpm build:sdk
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
PATH="$(nix-build --no-out-link nix/review-web.nix)/bin:$PATH" node testbench/review-internet-browser.ts
```

The Chromium test runs a real Linux shell, application and authenticated
loopback proxy with synthetic DNS and HTTPS destinations. It checks
consent, mixed public and private answers, the visible result of a
successful read and denial after revocation. No public DNS, external
site, organizational network or production identity provider is tested.
