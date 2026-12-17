/** @import { DirectNetwork, GatewayNetwork, Network } from './index.mjs' */

// One operation, one destination. Reconstruct the descriptor after the
// structured-clone boundary so callers cannot supply custom request options.
/**
 * @param {{ endpoint: string }} options
 * @returns {DirectNetwork}
 */
export function direct({ endpoint }) {
  const url = new URL(endpoint)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.href.includes('?') ||
    url.href.includes('#')
  )
    throw Error('Use an HTTPS endpoint without credentials, query or fragment')
  return { kind: 'direct', endpoint: url.href }
}
/**
 * @param {{ endpoint?: string, token: string }} options
 * @returns {Required<GatewayNetwork>}
 */
export function gateway({ endpoint = '/potty/v1/responses', token }) {
  if (
    typeof endpoint !== 'string' ||
    !/^\/[a-zA-Z0-9_-]+(\/[a-zA-Z0-9_-]+)*$/.test(endpoint) ||
    typeof token !== 'string' ||
    !/^[a-zA-Z0-9_-]{43}$/.test(token)
  )
    throw Error('Expected a local service path and a private gateway token')
  return { kind: 'gateway', endpoint, token }
}
/**
 * @param {Network | undefined} options
 * @param {string} origin
 * @returns {Required<Network> | undefined}
 */
export function networkOptions(options, origin) {
  if (options === undefined) return undefined
  const page = new URL(origin)
  if (
    page.protocol !== 'https:' &&
    !(
      page.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(page.hostname)
    )
  )
    throw Error('Networking requires HTTPS or localhost')
  if (options?.kind === 'gateway') return gateway(options)
  if (options?.kind === 'direct') return direct(options)
  throw Error('Unknown network provider')
}
