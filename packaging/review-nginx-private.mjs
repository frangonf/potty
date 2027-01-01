// Render from trusted installation and operator inputs only. The generated
// include names protected files but never embeds any service credential.
import { lstatSync, realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { parseArgs } from 'node:util'
import { regular } from '../packages/session/src/node/review.mjs'
import { REPOSITORY } from '../services/reviews/store.ts'
import { operatorPath, renderReviewSites } from './review-nginx.mjs'

function checkInclude(file, site) {
  const stat = lstatSync(operatorPath(file))
  const owner = process.getuid?.()
  const parent = lstatSync(dirname(file))
  if (
    file.startsWith(site + '/') ||
    realpathSync(file) !== file ||
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.uid !== owner ||
    (parent.uid !== 0 && parent.uid !== owner) ||
    (parent.mode & 0o022) !== 0 ||
    ![0o400, 0o600].includes(stat.mode & 0o7777) ||
    stat.size > 128
  )
    throw Error(
      'Expected an operator-owned private credential include outside the site',
    )
  const bytes = Buffer.from(regular(file, 128)).toString('latin1')
  if (!/^proxy_set_header Authorization "Bearer [a-f0-9]{64}";\n$/.test(bytes))
    throw Error('Expected one canonical bearer directive')
  return bytes
}

// The one internal auth subrequest has a different URI from its parent.
// Direct requests for that path are still rejected by "internal".
const maps = `map $uri $potty_checked_path {
    volatile;
    /_potty_auth /_potty_auth;
    default $potty_raw_path;
}
map $uri $potty_cache {
    volatile;
    default "no-cache";
    / "private, no-store";
    /index.html "private, no-store";
}
map "$request_method:$content_length" $potty_publish_size {
    default 0;
    "~^PUT:[1-9][0-9]{0,7}$" 1;
    "~^DELETE:0?$" 1;
}
map $http_origin $potty_read_origin {
    default $http_origin;
    "" "https://$host";
}
limit_req_zone $binary_remote_addr zone=potty_control:1m rate=20r/s;`

const session =
  'if ($http_cookie = "") { return 403; } auth_request /_potty_auth;'
const entry = 'limit_req zone=potty_control burst=40 nodelay; ' + session
// Explicit header lists also exclude X-Forwarded-*, cookies and browser
// credentials. The only component that consumes a cookie is /check.
const proxy = `proxy_http_version 1.1;
    proxy_pass_request_headers off;
    proxy_set_header Host $host;
    proxy_set_header Connection close;
    proxy_next_upstream off;
    proxy_ignore_client_abort off;
    proxy_buffering off;
    proxy_request_buffering off;
    proxy_cache off;
    proxy_redirect off;
    proxy_connect_timeout 3s;
    proxy_send_timeout 60s;
    proxy_read_timeout 65s;
    proxy_ignore_headers X-Accel-Redirect Set-Cookie;
    proxy_hide_header Set-Cookie;
    proxy_hide_header Location;
    proxy_hide_header WWW-Authenticate;
    proxy_hide_header Access-Control-Allow-Origin;
    proxy_hide_header Authorization;
    proxy_hide_header X-Potty-Reviewer;`
const api = `if ($request_uri != $uri) { return 404; }
    if ($http_transfer_encoding != "") { return 400; }
    if ($http_content_encoding != "") { return 400; }
    limit_req zone=potty_control burst=40 nodelay;
    add_header Cache-Control "private, no-store" always;
    proxy_hide_header Cache-Control;
    gzip off;
    ${proxy}
    proxy_set_header Origin $http_origin;
    proxy_set_header Sec-Fetch-Site $http_sec_fetch_site;`
const reviewer = `if ($http_authorization != "") { return 403; }
    if ($http_sec_fetch_site != same-origin) { return 403; }
    ${session}`

function gatewayRoutes({ port, include }) {
  const fields = [
    'Review',
    'Offer',
    'Grant',
    'Writes',
    'Monitor',
    'Internet',
    'Path',
    'Method',
    'Type',
  ]
  return `
location ~ "^/review-gateway/(list|open|call|close)$" {
    if ($request_method != POST) { return 405; }
    if ($http_origin != "https://$host") { return 403; }
    ${api}
    ${reviewer}
    auth_request_set $potty_identity $upstream_http_x_potty_reviewer;
    client_max_body_size 8m;
    postpone_output 0;
    proxy_set_header Content-Length $content_length;
    proxy_set_header X-Potty-Reviewer $potty_identity;
    ${fields.map((name) => 'proxy_set_header X-Potty-' + name + ' $http_x_potty_' + name.toLowerCase() + ';').join('\n    ')}
    include ${include};
    proxy_pass http://127.0.0.1:${port};
}`
}

/**
 * @typedef {{cert:string,key:string}} TLS
 * @param {{site:string,host:TLS,preview:TLS,repository:string,authPort:number,servicePort:number,readInclude:string,gateway?:{port:number,include:string},loopbackPort?:number}} options
 */
export function privateReviewNginx({
  site,
  host,
  preview,
  repository,
  authPort,
  servicePort,
  readInclude,
  gateway,
  loopbackPort,
}) {
  const ports = [authPort, servicePort, ...(gateway ? [gateway.port] : [])]
  if (
    typeof repository !== 'string' ||
    !REPOSITORY.test(repository) ||
    new Set(ports).size !== ports.length ||
    ports.some(
      (port) =>
        !Number.isInteger(port) ||
        port < 1024 ||
        port > 65535 ||
        port === loopbackPort,
    )
  )
    throw Error(
      'Expected one repository and distinct unprivileged loopback ports',
    )
  const read = checkInclude(readInclude, site)
  if (gateway && read === checkInclude(gateway.include, site))
    throw Error('Read and gateway credentials must differ')
  const routes = `
location = /_potty_auth {
    internal;
    ${proxy}
    proxy_method GET;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_set_header Cookie $http_cookie;
    proxy_set_header X-Potty-Repository "${repository}";
    proxy_pass http://127.0.0.1:${authPort}/check;
}

location ~ "^/reviews/[a-f0-9]{64}[.](json|bin)$" {
    if ($request_method != GET) { return 405; }
    if ($potty_read_origin != "https://$host") { return 403; }
    ${api}
    ${reviewer}
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    include ${readInclude};
    proxy_pass http://127.0.0.1:${servicePort};
}

location ~ "^/reviews/[a-f0-9]{64}$" {
    if ($request_method !~ ^(PUT|DELETE)$) { return 405; }
    if ($http_cookie != "") { return 403; }
    if ($http_origin != "") { return 403; }
    if ($http_sec_fetch_site != "") { return 403; }
    if ($http_authorization !~ "^Bearer [a-f0-9]{64}$") { return 403; }
    if ($potty_publish_size = 0) { return 400; }
    ${api}
    client_max_body_size 64m;
    proxy_set_header Content-Length $content_length;
    proxy_set_header Content-Type $http_content_type;
    proxy_set_header Authorization $http_authorization;
    proxy_set_header X-Potty-PR $http_x_potty_pr;
    proxy_set_header X-Potty-SHA $http_x_potty_sha;
    proxy_set_header X-Potty-Expires $http_x_potty_expires;
    proxy_pass http://127.0.0.1:${servicePort};
}
${gateway ? gatewayRoutes(gateway) : ''}`
  return renderReviewSites({ site, host, preview, loopbackPort }, routes, {
    entry,
    maps,
    gateway: !!gateway,
  })
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: Object.fromEntries(
      [
        'site',
        'host-cert',
        'host-key',
        'preview-cert',
        'preview-key',
        'repository',
        'auth-port',
        'service-port',
        'read-include',
        'gateway-port',
        'gateway-include',
      ].map((name) => [name, { type: 'string' }]),
    ),
  })
  const gateway =
    values['gateway-port'] !== undefined ||
    values['gateway-include'] !== undefined
      ? {
          port: Number(values['gateway-port']),
          include: values['gateway-include'],
        }
      : undefined
  process.stdout.write(
    privateReviewNginx({
      site: values.site,
      host: { cert: values['host-cert'], key: values['host-key'] },
      preview: { cert: values['preview-cert'], key: values['preview-key'] },
      repository: values.repository,
      authPort: Number(values['auth-port']),
      servicePort: Number(values['service-port']),
      readInclude: values['read-include'],
      gateway,
    }),
  )
}
