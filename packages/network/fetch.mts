import { networkOptions } from './index.mjs'
import type { Network } from './index.mjs'

export const requestLimit = 4 * 1024 * 1024
export const responseLimit = 32 * 1024 * 1024

// The caller consumes the streaming response and owns its cancellation signal.
// Neither a guest URL nor any guest headers cross into the browser request.

export async function postResponses(
  options: Network | undefined,
  body: Uint8Array<ArrayBuffer>,
  signal: AbortSignal,
  origin: string = location.origin,
  send: typeof fetch = fetch,
) {
  const route = networkOptions(options, origin)
  if (
    !route ||
    !(body instanceof Uint8Array) ||
    !body.length ||
    body.length > requestLimit
  )
    throw Error('Invalid model request')
  const trusted = route.kind === 'gateway'

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
  }
  if (trusted) headers.Authorization = 'Bearer ' + route.token
  return send(trusted ? new URL(route.endpoint, origin).href : route.endpoint, {
    method: 'POST',
    body,
    headers,
    signal,
    redirect: 'error',
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    mode: trusted ? 'same-origin' : 'cors',
  })
}
