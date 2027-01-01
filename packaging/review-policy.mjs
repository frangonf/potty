import { previewHeaders } from '../packages/session/src/assets.mjs'

// Trusted deployment settings never come from the artifact or query string.
function site(origin) {
  const url = typeof origin === 'string' && URL.parse(origin)
  if (
    !url ||
    url.origin !== origin ||
    url.port === '0' ||
    url.hostname.length > 253 ||
    !/^https:\/\/[a-z\d][a-z\d.-]*\.[a-z]+(?::\d+)?$/.test(origin) ||
    url.hostname
      .split('.')
      .some(
        (part) =>
          !part ||
          part.length > 63 ||
          part.startsWith('-') ||
          part.endsWith('-'),
      )
  )
    throw Error('Expected an exact HTTPS origin without a path')
  return url.hostname
}

/** @param {{origin:string, preview:string, relay?:string, local?:boolean, gateway?:boolean}} settings */
export function resolveSite({
  origin,
  preview,
  relay = undefined,
  local = false,
  gateway = false,
}) {
  const owner = site(origin)
  if (typeof preview !== 'string' || !preview.startsWith('https://{slot}.'))
    throw Error('Use https://{slot}.your-display-domain.example')
  const slot = '0'.repeat(36)
  const target = site(preview.replace('{slot}', slot)).slice(slot.length + 1)
  // Conservative guard only. Deployment also requires a public-suffix
  // aware check by the operator and a dedicated cookie site.
  const tail = (name) => name.split('.').slice(-2).join('.')
  if (!target.includes('.') || tail(target) === tail(owner))
    throw Error('Use a separate site for untrusted displays')
  if (relay !== undefined) site(relay)
  if (typeof local !== 'boolean' || typeof gateway !== 'boolean')
    throw Error('Expected explicit connection options')
  return { origin, preview, relay, local, gateway }
}

export function sitePolicy({ origin, preview, local, relay }) {
  const display = previewHeaders({ hostOrigin: origin })
  const sources = ["'self'"]
  if (local) sources.push('http://127.0.0.1:*')
  if (relay) sources.push(relay, relay.replace(/^http/, 'ws'))
  return {
    host: {
      'Referrer-Policy': display['Referrer-Policy'],
      'Permissions-Policy': display['Permissions-Policy'],
      'X-Content-Type-Options': display['X-Content-Type-Options'],
      'X-DNS-Prefetch-Control': display['X-DNS-Prefetch-Control'],
      'Content-Security-Policy': [
        "default-src 'none'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "worker-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "font-src 'self'",
        "img-src 'self' data:",
        "base-uri 'none'",
        "object-src 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
        'frame-src ' + preview.replace('{slot}', '*'),
        'connect-src ' + sources.join(' '),
      ].join('; '),
    },
    preview: display,
  }
}
