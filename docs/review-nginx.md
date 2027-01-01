# Serve a public review with Nginx

The [Nginx configuration generator](../packaging/review-nginx.mjs)
combines an installed Potty site with a separate [public review directory](review-static.md).
Nginx serves the trusted workspace, read-only runtime images and opaque
review files on one HTTPS origin. A different site serves the display
bootstrap at a new hostname per display. The application and database run
in the reviewer's browser.

Use this configuration only for public downloads cleared for anonymous
access. Both sites reject Authorization headers and the workspace site also
rejects cookies. For restricted
access, use the [private Nginx generator](review-nginx-private.md) and
the [private service](review-ci.md#private-service).

## Check the full path locally

From a [prepared development shell](development.md), set `CHROME` to a
compatible headless Chromium executable. Run as an ordinary user on Linux.

```sh
export PATH="$(nix-build --no-out-link nix/review-web.nix)/bin:$PATH"
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
pnpm build:sdk
node testbench/review-static-server.ts
```

The [test](../testbench/review-static-server.ts) builds a fresh site and
a synthetic Field notes review in a private temporary directory under
`.potty-dev/`. It verifies and installs the public pair through the same
directory provider used by the trusted publisher. Nginx and OpenSSL come
from the [locked toolchain](../nix/review-web.nix).

The test checks the generated operator include, substitutes one unprivileged
loopback listener, runs `nginx -t` and starts a single Nginx process. Its
one-day certificate covers `reviews.test` and `*.potty-apps.test`. The test
browser trusts only the temporary key as an exception, resolves those names
to 127.0.0.1 and disables other DNS lookups. No system hosts or trust
settings change.

Checks cover the actual HTTPS responses, file hashes, content types,
security headers, byte ranges, worker registration, hostname separation,
canonical paths and denial of credentials and symlinks. Chromium opens
the public review, starts Linux, reads the SQLite seed and saves a note
through the isolated frontend. The display cannot read the host document.
The test closes the browser and server and removes the temporary site
and keys.

The check negotiates actual compressed and original JS, CSS, WASM and
startup pack responses. It verifies MIME types, byte lengths, headers,
decoded bytes, a transfer without Brotli, and a range request on each
asset. The isolated browser must receive the pack with Brotli encoding.

## Prepare an operator include

Use two dedicated, cookie-free HTTPS sites on separate registrable domains.
For example, point `reviews.example.org` and `*.apps.example.net` to a
dedicated Nginx instance with appropriate certificates. Check the actual
public suffixes before choosing the domains. The generator assumes standard
HTTPS port 443, direct TLS termination and a dedicated default server.

Application code on one display can set cookies for the parent of every
display, here `apps.example.net`. The display server only sends fixed files
and ignores cookies, but Nginx still answers 400 when they exceed its header
buffers. To stop one review from blocking the others in the same browser, use
a display parent that is on the [Public Suffix List](https://publicsuffix.org/).
Browsers then refuse cookies shared between displays. Never put another
service on the display domain or its parents.

1. Prepare `/srv/potty/reviews` with the [public provider](review-static.md#prepare-a-site).
   Give its publisher exclusive write access. Keep its credentials and
   staging directory outside both sites. The Nginx worker only needs read
   access to the published files.
2. Build the trusted site from reviewed Potty sources on a separate release
   path. Supply the guest image as above. Check [distribution obligations](../THIRD_PARTY.md#branch-preview-example)
   before making images or other assets available. Omit demo, gateway,
   local and relay options.
3. Render the include from that installation. These commands illustrate
   a fresh release on a host with existing operator-managed certificate
   paths. The generator reads the installed configuration and headers.
   It writes configuration text to stdout without reading private keys
   or starting a listener.

```sh
site=/srv/potty/releases/review-001
pnpm build:sdk
node packaging/review-site.mjs \
  --host https://reviews.example.org \
  --preview 'https://{slot}.apps.example.net' \
  --out "$site"

node packaging/review-nginx.mjs \
  --site "$site" --reviews /srv/potty/reviews \
  --host-cert /etc/nginx/tls/reviews-chain.pem \
  --host-key /etc/nginx/tls/reviews.key \
  --preview-cert /etc/nginx/tls/apps-chain.pem \
  --preview-key /etc/nginx/tls/apps.key \
  > potty-public.conf
```

Use absolute paths without spaces or shell substitutions in the configuration.
Keep all TLS material outside the public roots. Give the web worker traversal
access to the release directory and its parents and read-only access to
the installed assets. The release builder creates a private directory by
default. Keep ownership separate from the review publisher.

Review the generated file, install it under operator control and include it
once in the dedicated Nginx `http` block. For example, an existing service
can use `include /etc/nginx/potty-public.conf;` inside that block. Validate
the complete configuration with `nginx -t` before activating it. Keep
directory listings, SPA fallbacks, proxy handlers, credential injection
and response rewriting disabled. Only HTTP GET and HEAD are accepted.

The include verifies the installation's `headers.json` against the site
policy when generated. It serves only known installed files and requests
revalidation on every visit. Only a UUID display origin may
register `/potty-sw.js`. The trusted host uses the
[review location rules](../examples/review-ci/static/reviews.nginx.conf)
for `/reviews/<id>.json`, `/reviews/<id>.bin` and the optional
[public layer index](review-layer.md) `/reviews/<id>.layers`. Those files are attachments
with `nosniff`, a restrictive content security policy and `no-store`.

Regenerate and validate the include for each site release. Adding new
review pairs needs no Nginx change. Use the trusted [publish and expiry
commands](review-static.md#publish-one-build) for the public store. Nginx
can serve expired bytes until the cleanup job removes them. The loopback
test covers a single local Nginx process. Production DNS, certificate
renewal, host permissions and upstream proxies require separate checks.

## Compress large assets once

The installer creates Brotli siblings for trusted host scripts, styles,
WASM and any [startup packs](review-warm.md). Install those siblings
alongside the originals before rendering the include. A client explicitly
accepting Brotli receives the compressed representation at the original
URL, with the original content type, `Content-Encoding: br` and
`Vary: Accept-Encoding`. The generated config needs no compression module.
Keep external compression filters disabled. A range request or a zero
Brotli weight uses the original bytes. Direct requests to `.br` paths fail.
Review payloads, the display shell, configuration, HTML and EROFS disks
always use their original representation.

Use `--pack` to install a verified range pack where a profile exists.
Use `--optimize` for the same pack and higher density Brotli on the pack
and WASM assets. Higher density spends more CPU during site installation.
Both options keep the original image, verify the decoded bytes and permit
the ordinary range fallback. The installer uses only the selected trusted
images and does not boot or execute a review.
