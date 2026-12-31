// Render an http{} include from a trusted site installation. No review
// bundle, network request, private key or PR-controlled template.
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { resolveSite, sitePolicy } from './review-policy.mjs'
import { precompressible, prefer, refuse } from './review-compression.mjs'

const template = new URL(
  '../examples/review-ci/static/reviews.nginx.conf',
  import.meta.url,
)
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))

// No interpolation, directives or whitespace from paths in generated config.
export function operatorPath(input) {
  if (
    typeof input !== 'string' ||
    resolve(input) !== input ||
    !/^\/[a-zA-Z0-9._+/-]+$/.test(input)
  )
    throw Error('Expected an absolute operator path without special characters')
  return input
}

function directory(input) {
  if (
    realpathSync(operatorPath(input)) !== input ||
    !lstatSync(input).isDirectory()
  )
    throw Error('Expected a real directory without symlinks')
  return input
}

// Keep the public surface tied to the installed guest and display assets.
// In particular, adding an unrelated file before rendering must fail closed.
const displayFiles =
  /^\/(?:potty-sw\.js|__potty\/(?:index\.html|(?:shell|entry|ws)\.js))$/
const hostFiles = [
  /^\/(?:LICENSE|THIRD_PARTY\.md|index\.html|config\.json|review\.css|main\.js|module-[A-Z0-9]{8}\.js)$/,
  /^\/(?:(?:node|fastapi|vite)-[a-f0-9]{16}\.erofs|[a-f0-9]{64}\.pack)$/,
  /^\/potty\/(?:worker\.mjs|(?:ghostty|unkernel)\.wasm|SOURCES\.txt)$/,
  /^\/potty\/(?:(?:ghostty|unkernel|hashes|fflate|react|react-dom|scheduler)-LICENSE|unkernel-LICENSE-MIT|ghostty-THIRD_PARTY_NOTICES\.md|unkernel-THIRD-PARTY\.md)$/,
]

function locations(root, preview, entryGuard) {
  // Only serve the files installed at generation time. Private files, extra
  // review objects, build-time .br sidecars and directory listings stay out.
  const routes = []
  const entries = readdirSync(directory(root), {
    withFileTypes: true,
    recursive: true,
  })
  const paths = new Set(
    entries.map(
      (entry) => '/' + relative(root, join(entry.parentPath, entry.name)),
    ),
  )
  for (const entry of entries) {
    const file = '/' + relative(root, join(entry.parentPath, entry.name))
    if (entry.name.startsWith('.') || file === '/reviews')
      throw Error('Unexpected public site entry')
    if (entry.isDirectory()) continue
    if (!entry.isFile()) throw Error('Expected regular site assets')
    if (file.endsWith('.br')) {
      const source = file.slice(0, -3)
      if (preview || !precompressible(source) || !paths.has(source))
        throw Error('Unexpected public site variant')
      continue
    }
    if (
      !(preview
        ? displayFiles.test(file)
        : hostFiles.some((rule) => rule.test(file)))
    )
      throw Error('Unexpected public site asset')
    const guard = entryGuard
      ? 'if ($request_method !~ ^(GET|HEAD)$) { return 405; } if ($http_authorization != "") { return 403; } ' +
        (file === '/index.html' ? entryGuard + ' ' : '')
      : ''
    if (!preview && precompressible(file) && paths.has(file + '.br')) {
      const type = file.endsWith('.pack')
        ? 'application/octet-stream'
        : file.endsWith('.css')
          ? 'text/css'
          : file.endsWith('.wasm')
            ? 'application/wasm'
            : 'text/javascript'
      // The physical extension may be .br. Preserve the logical MIME type
      // and inherit the server's CSP and other headers in either case.
      routes.push(
        `location = ${file} { ${guard}set $potty_variant Accept-Encoding; default_type ${type}; try_files ${file}$potty_sidecar =404; }`,
      )
      continue
    }
    const worker =
      preview && file !== '/potty-sw.js'
        ? 'if ($http_service_worker != "") { return 403; } '
        : ''
    const target = `{ ${guard}${worker}try_files ${file} =404; }`
    routes.push(`location = ${file} ${target}`)
    if (file.endsWith('/index.html'))
      routes.push(`location = ${file.slice(0, -'index.html'.length)} ${target}`)
  }
  return routes.sort().join('\n    ')
}

/**
 * @typedef {{cert: string, key: string}} TLS
 * @param {{site: string, reviews: string, host: TLS, preview: TLS, loopbackPort?: number}} options
 */
export function reviewNginx({ site, reviews, host, preview, loopbackPort }) {
  directory(site)
  if (
    basename(directory(reviews)) !== 'reviews' ||
    !lstatSync(join(reviews, '.potty-public-v1')).isFile() ||
    reviews.startsWith(site + '/') ||
    site.startsWith(reviews + '/')
  )
    throw Error('Use an initialized, separate public reviews directory')
  const include = readFileSync(template, 'utf8')
  if (include.split('root /srv/potty;').length !== 2)
    throw Error('Expected the public directory template')
  const routes = include.replace(
    'root /srv/potty;',
    'root ' + dirname(reviews) + ';',
  )
  return renderReviewSites({ site, host, preview, loopbackPort }, routes, {
    reviews,
  })
}

// Internal to the two trusted generators. Never accept directives from
// project configuration, review bytes, or site installation metadata.
/**
 * @param {{site:string, host:TLS, preview:TLS, loopbackPort?:number}} options
 * @param {string} routes
 * @param {{reviews:string} | {entry:string, gateway:boolean, maps:string}} mode
 */
export function renderReviewSites(
  { site, host, preview, loopbackPort },
  routes,
  mode,
) {
  directory(site)
  const restricted = 'entry' in mode
  const config = json(join(site, 'host/config.json'))
  const settings = resolveSite(config)
  const policy = sitePolicy(settings)
  const origin = new URL(settings.origin)
  const app = new URL(settings.preview.replace('{slot}.', ''))
  if (
    origin.port ||
    app.port ||
    config.examples ||
    settings.relay ||
    (restricted
      ? settings.gateway !== mode.gateway || config.publicLayers
      : settings.gateway) ||
    settings.local ||
    !isDeepStrictEqual(policy, json(join(site, 'headers.json')))
  )
    throw Error('Expected matching site options and installation headers')
  let listen = '443'
  if (loopbackPort !== undefined) {
    if (
      !Number.isInteger(loopbackPort) ||
      loopbackPort < 1024 ||
      loopbackPort > 65535
    )
      throw Error('Expected an unprivileged loopback port')
    listen = '127.0.0.1:' + loopbackPort
  }
  const displayName =
    '"~^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}[.]' +
    app.hostname.replaceAll('.', '[.]') +
    '$"'
  function tlsPath(input) {
    if (
      operatorPath(input).startsWith(site + '/') ||
      (!restricted && input.startsWith(mode.reviews + '/'))
    )
      throw Error('TLS files must be outside the public roots')
    return input
  }
  const logging = restricted
    ? '\n    access_log off;\n    error_log /dev/null emerg;'
    : ''
  function server(area, name, tls) {
    const root = join(site, area)
    const authenticated = restricted && area === 'host'
    const headers = Object.entries(policy[area]).map(
      ([key, value]) => `add_header ${key} "${value}" always;`,
    )
    return `
server {
    listen ${listen} ssl;
    server_name ${name};
    ssl_certificate ${tlsPath(tls.cert)};
    ssl_certificate_key ${tlsPath(tls.key)};
    root ${root};
    server_tokens off;${logging}
    disable_symlinks on;
    autoindex off;
    default_type application/octet-stream;
    types {
        text/html html;
        text/javascript js mjs;
        application/json json;
        application/wasm wasm;
        text/css css;
        text/plain txt md;
    }
    if ($ssl_server_name != $host) { return 421; }
    if ($http_host != $host) { return 421; }
    if ($uri != ${authenticated ? '$potty_checked_path' : '$potty_raw_path'}) { return 404; }
    ${
      authenticated
        ? 'http2 on;'
        : `if ($request_method !~ ^(GET|HEAD)$) { return 405; }${
            // A hostile display can set a cookie for every sibling display.
            // Static files ignore it, so it cannot lock out other reviews.
            area === 'host'
              ? '\n    if ($http_cookie != "") { return 403; }'
              : ''
          }
    if ($http_authorization != "") { return 403; }`
    }
    ${area === 'host' ? 'if ($http_service_worker != "") { return 403; }' : ''}
    add_header Cache-Control ${authenticated ? '$potty_cache' : '"no-cache"'} always;
    ${headers.join('\n    ')}
    ${area === 'host' ? 'set $potty_variant "";\n    add_header Vary $potty_variant;\n    add_header Content-Encoding $potty_encoding;' : ''}

    ${locations(root, area === 'preview', authenticated ? mode.entry : undefined)}
    location / { return 404; }
    ${area === 'host' ? routes.trim().replaceAll('\n', '\n    ') : ''}
}
`
  }
  const sites =
    server('host', origin.hostname, host) +
    server('preview', displayName, preview)
  return `# Potty ${restricted ? 'private' : 'public'} review sites. Include once inside http {}.
${restricted ? mode.maps + '\n' : ''}map $request_uri $potty_raw_path {
    "~^([^?]*)" $1;
}

# Offer Brotli only on installed trusted variants without a range.
map $http_range $potty_accept {
    default "";
    "" $http_accept_encoding;
}
map $potty_accept $potty_br {
    default 0;
    "~*${refuse.source}" 0;
    "~*${prefer.source}" 1;
}
map "$potty_variant:$potty_br" $potty_encoding {
    default "";
    "Accept-Encoding:1" br;
}
map $potty_encoding $potty_sidecar {
    default "";
    br .br;
}

server {
    listen ${listen} ssl default_server;
    ssl_reject_handshake on;${logging}
    return 421;
}
${sites}`
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      site: { type: 'string' },
      reviews: { type: 'string' },
      'host-cert': { type: 'string' },
      'host-key': { type: 'string' },
      'preview-cert': { type: 'string' },
      'preview-key': { type: 'string' },
    },
  })
  process.stdout.write(
    reviewNginx({
      site: values.site,
      reviews: values.reviews,
      host: { cert: values['host-cert'], key: values['host-key'] },
      preview: { cert: values['preview-cert'], key: values['preview-key'] },
    }),
  )
}
