# Serve private PR reviews with Nginx

Use the [private generator](../packaging/review-nginx-private.mjs) for one
repository and one access group. It connects a trusted Potty installation,
your session validator and the [private service](review-ci.md#private-service).
Every admitted reviewer can read every unexpired artifact in that store if
they know its ID. Use separate deployments for different audiences.

The browser downloads a private artifact after authorization. Linux, the
application and its database run in that browser. A separate cookie-free
site serves the display bootstrap. Publishing and authentication run
outside the PR build.

**Check runtime distribution rights before deployment.** The installed
configuration, UI scripts, styles, notices, WASM, worker, guest images,
optional startup packs and display assets are readable anonymously.
Runtime requests deliberately omit credentials. Keep private data out
of these assets and review [image and dependency obligations](../THIRD_PARTY.md#branch-preview-example).
If the assets require restricted access, gate both sites at the network
boundary, for example on an operator-controlled private network. Check
the reachability of both domains and the publisher before enabling the
service. Session checks alone leave these assets available.

## Trusted services

Use a dedicated Nginx installation with TLS, HTTP/2 and `auth_request`.
Terminate TLS directly on port 443. The trusted workspace and wildcard
display require separate registrable domains and certificates. Check the
public suffixes before choosing the domains. Keep every listener sharing
the workspace hostname under the same operator's control.

Start these services on distinct IPv4 loopback ports in a trusted, isolated
host or network namespace. An untrusted local process able to claim a
vacated upstream port could receive credentials. Protect supervision,
process isolation and the service configuration accordingly.

| Example address        | Responsibility                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `127.0.0.1:8790/check` | Existing session validator. Authorize the exact repository for each request.                                                    |
| `127.0.0.1:8791`       | Run `node services/reviews/server.ts` with the [private service settings](review-ci.md#private-service).                        |
| `127.0.0.1:8792`       | Optionally run `node services/review-gateway/server.ts` with a [reviewed gateway policy](review-gateway.md#trusted-deployment). |

Use the same exact `POTTY_REPOSITORY`, `POTTY_ORIGIN` and private store
where applicable. The gateway policy must name that origin. Keep the
store outside both web roots. Configure distinct random 32-byte keys as
64 lowercase hex characters. Give the protected publishing job and the
private service the publication key. Only the private service and proxy
need the read key. Only the gateway and proxy need the gateway key.

### Authentication contract

Establish a session before opening the PR link. An existing trusted sign-in
service can do this on the same hostname using a separate HTTPS listener,
for example `https://reviews.example.org:8443`. Issue a short-lived,
host-only session cookie such as `__Host-review` with `Path=/`, `Secure`,
`HttpOnly` and `SameSite=Lax`. Cookies apply across ports on that host.
The sign-in handler and account integration are operator responsibilities.

Nginx makes an internal, bodyless GET to the fixed `/check` endpoint with
the workspace Host, the Cookie header and the configured
`X-Potty-Repository`. It discards client-supplied identity headers.
The validator must verify the live session and current access to that exact
repository, reject ambiguous cookies and deny unknown repositories. Return
204 on approval and 403 otherwise. Nginx accepts any 2xx, so never return
a sign-in page with status 200. Redirects and unavailable authentication
fail closed. The subrequest cannot renew a browser cookie.

For the optional gateway, also return exactly one `X-Potty-Reviewer` header
on success with the authenticated user's stable policy identifier. The
gateway independently checks that identity and review against its policy.
A session alone grants no service connection.

## Prepare a release

Use the [prepared toolchain](development.md) and reviewed Potty sources.
Use fresh absolute release paths without spaces or symlinks. The example
installs the trusted Node runtime and leaves the optional gateway off.

```sh
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
site=/srv/potty/releases/private-001
pnpm build:sdk
node packaging/review-site.mjs \
  --host https://reviews.example.org \
  --preview 'https://{slot}.apps.example.net' \
  --out "$site"
```

Give the web worker traversal and read access to the release. Keep it
read-only and independent from the review publisher. Leave demo reviews,
public layers, local pairing and relay support disabled.

Have the operator's secret manager render `/etc/nginx/potty/read.inc` with
one directive and one trailing newline. Replace the placeholder with the
value of `POTTY_READ_KEY` in the protected file only.

```nginx
proxy_set_header Authorization "Bearer <64 lowercase hex characters>";
```

Use a regular single-link file with mode 0400 or 0600 owned by the account
running the generator. Its directory must be owned by that account or root
and deny group and other write access. Protect the entire path and keep
all keys and includes outside every web root. The Nginx master must be
able to read the file. The generator validates the directive, then emits
only an include path. Keep tracing off and never use `nginx -T` or upload
a configuration dump. It would expose the expanded credential.

```sh
umask 077
node packaging/review-nginx-private.mjs \
  --site "$site" --repository example/notes \
  --auth-port 8790 --service-port 8791 \
  --read-include /etc/nginx/potty/read.inc \
  --host-cert /etc/nginx/tls/reviews-chain.pem \
  --host-key /etc/nginx/tls/reviews.key \
  --preview-cert /etc/nginx/tls/apps-chain.pem \
  --preview-key /etc/nginx/tls/apps.key \
  > potty-private.conf
```

For the gateway, add `--gateway` to the site build. Prepare a second
protected file in the same format with `POTTY_PROXY_KEY`. Add
`--gateway-port 8792 --gateway-include /etc/nginx/potty/gateway.inc` to
the generator. The site and proxy options must agree.

Review the generated file and include it once inside the dedicated Nginx
`http` block. Use a clean configuration without inherited response filters,
proxy cache, rewrites, CORS or fallback routes. The generated servers
disable access and diagnostic logs. Disable request and credential logging
in surrounding infrastructure and the authentication service too. Protect
temporary storage, apply resource quotas and verify the full configuration
with `nginx -t` before activation. Regenerate and validate on each release
and key rotation, then reload Nginx and retire workers holding old keys.

## Delivery and revocation

- The workspace entry points `/` and `/index.html` require a session. The
  application receives the original query, including the review ID.
- Each GET of `/reviews/<id>.json` or `/reviews/<id>.bin` requires fresh
  authorization and same-origin fetch metadata. Nginx rejects a browser
  Authorization header, removes cookies and injects the read key for
  that one request. The private service checks expiry on every read.
- The [protected publisher](review-ci.md) uses PUT and DELETE at
  `/reviews/<id>` with its own bearer key. Nginx rejects browser cookies,
  Origin and Sec-Fetch-Site on that route. It forwards the publisher's
  credential to the service for verification. The upload cap is 64 MiB.
- When enabled, each POST to `/review-gateway/list`, `open`, `call` or
  `close` requires the exact origin, same-origin fetch metadata and a new
  authorization check. Nginx streams the monitor response without buffering
  or compression. The request cap is 8 MiB and per-service policy can lower
  it. Revoke active grants through the [gateway](review-gateway.md)
  when withdrawing access. Session withdrawal blocks subsequent requests
  but cannot interrupt an already authorized transfer or recall downloaded
  data.
- Nginx limits the workspace entry points, review files, publishing and
  gateway calls together to 20 requests per second per client address, with
  a burst of 40. Further requests get status 503, and an application sees
  a failed service call. Reviewers behind one shared address share this limit.
  Raise `rate` and `burst` for the `potty_control` zone in the generated file
  if approved services need more, and repeat the change for each release.

The proxy accepts only canonical 64-character lowercase hex review IDs
and rejects query strings on service routes. Each display hostname is a
UUID under the dedicated wildcard site. Display requests with Authorization
are denied. The display serves fixed public files and ignores cookies, which
another display could have set. Choose its domain as described for the
[public site](review-nginx.md#prepare-an-operator-include).

## Verify the deployment path on loopback

Run as an ordinary Linux user. Use the installed Playwright headless shell
or set `CHROME` to a compatible Chromium executable.

```sh
export PATH="$(nix-build --no-out-link nix/review-web.nix)/bin:$PATH"
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
pnpm build:sdk
node testbench/review-nginx-private.ts
```

The [test](../testbench/review-nginx-private.ts) creates a disposable
certificate, a synthetic HTTPS session issuer, a validator, the real
private service and a gateway with a fake destination. It checks the CLI
output, runs Nginx on an unprivileged loopback port and publishes a
synthetic review. Chromium signs in, opens SQLite in browser Linux, uses
an approved API and revokes it. Checks include cross-site denial, forged
headers, redirects, absent and withdrawn sessions, expiry, deletion and
empty Nginx logs. All generated files live under `.potty-dev/` and are
removed after the run. The test uses no external identity provider, live
GitHub job, DNS change or private network.
