// Rules shared by the preview's service worker, its static host and the tests.

/** Branch pages stay on their own origin. Links can still leave the preview. */
export const PREVIEW_CSP = [
  "default-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' data: blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ')

/** The preview's own pages. Branch files cannot use this path. */
export const RESERVED = '/__potty/'
export const PREVIEW_LOCK = 'potty-preview'

/** Match whole path segments, so /api covers /api/notes but not /apiary. */
export function isBackend(path: string, prefixes: string[]) {
  if (path.startsWith(RESERVED)) return false
  return prefixes.some((prefix) => {
    const base = prefix.replace(/\/$/, '')
    return path === base || path.startsWith(base + '/')
  })
}

/** Keep server redirects in the preview and apply the preview's policy. */
export function previewHeaders(
  headers: [string, string][],
  { port, site, url }: { port: number; site: string; url: string },
) {
  const result = new Headers(headers)
  for (const name of [
    'Content-Security-Policy-Report-Only',
    'X-Frame-Options',
    'Service-Worker-Allowed',
  ])
    result.delete(name)
  result.set('Content-Security-Policy', PREVIEW_CSP)
  const location = result.get('Location')
  if (location !== null) {
    const target = URL.parse(location, url)
    if (
      target?.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(target.hostname) &&
      target.port === String(port)
    )
      result.set('Location', site + target.pathname + target.search)
    else if (target) result.set('Location', target.href)
  }
  return result
}
