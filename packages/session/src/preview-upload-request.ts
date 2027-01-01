import { MAX_BODY } from './app-limits.ts'

const Native = globalThis.Request
export const missingRequestStream = !('body' in Native.prototype)

function limit(bytes: number) {
  if (bytes > MAX_BODY) throw RangeError('Request body exceeds 8 MiB')
}

// Never consume an opaque request with arrayBuffer() or blob(). Only accept
// known, size-checkable inputs. Bound the UTF-8 output while encoding it.
export function uploadBlob(body?: BodyInit | null): Blob | null {
  if (body == null) return null
  if (typeof body === 'string') {
    limit(body.length)
    const bytes = new Uint8Array(Math.min(body.length * 3, MAX_BODY))
    const { read, written } = new TextEncoder().encodeInto(body, bytes)
    if (read !== body.length) throw RangeError('Request body exceeds 8 MiB')
    return new Blob([bytes.subarray(0, written)], {
      type: 'text/plain;charset=UTF-8',
    })
  }
  if (body instanceof Blob) {
    limit(body.size)
    return body
  }
  if (ArrayBuffer.isView(body) || body instanceof ArrayBuffer) {
    limit(body.byteLength)
    return new Blob([body])
  }
  throw TypeError('Unsupported upload. Supply text, bytes or a Blob.')
}

// The pinned Unkernel calls new Request(url, init) then checks req.body.
// Inject this binding only in our dedicated guest worker. Never change the
// global constructor. The stream is on the request, so a separate SDK copy
// can consume it without sharing a registry or depending on object identity.
export const Request: typeof Native = missingRequestStream
  ? class extends Native {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        if (
          typeof input !== 'string' ||
          !input.startsWith('http://localhost') ||
          new URL(input).hostname !== 'localhost'
        ) {
          super(input, init)
          return
        }
        const blob = uploadBlob(init?.body)
        super(input, { ...init, body: blob })
        const source = new Response(blob)
        Object.defineProperties(this, {
          body: { value: source.body },
          bodyUsed: { get: () => source.bodyUsed || super.bodyUsed },
        })
      }
    }
  : Native
