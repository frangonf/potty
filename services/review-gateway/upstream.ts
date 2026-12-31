import { request as https } from 'node:https'
import { request as http } from 'node:http'
import { networkInterfaces } from 'node:os'
import { Readable } from 'node:stream'
import { addressKind, validName } from '../../packages/netbird/src/options.ts'
import {
  bodyBytes,
  hasBody,
  reply,
} from '../../packages/network/src/connect-wire.ts'

export type PublicTarget = {
  kind: 'https'
  hostname: string
  address: string
  port: 443
}
export type MeshTarget = { kind: 'netbird'; address: string; port: number }
export type Overlay = { device: string; address: string }

// No DNS resolution or alternate address family. Reject special-use space
// even when pinned by the operator.
export function publicTarget(address: string) {
  return (
    addressKind(address) === 'public' &&
    address !== '168.63.129.16' && // Azure platform services
    !/^(?:192\.(?:0\.(?:0|2)|31\.196|52\.193|88\.99|175\.48)|198\.(?:1[89]\.\d+|51\.100)|203\.0\.113)\./.test(
      address,
    )
  )
}

export function publicSocket(target: PublicTarget) {
  const { hostname, address, port } = target
  if (
    !publicTarget(address) ||
    port !== 443 ||
    typeof hostname !== 'string' ||
    !validName(hostname) ||
    !hostname.includes('.') ||
    /\.(?:local|localhost|internal|onion|home\.arpa)$/.test(hostname)
  )
    throw Error('Expected an allowlisted HTTPS name and public IPv4')
  return {
    hostname: address,
    port,
    servername: hostname,
    rejectUnauthorized: true,
  }
}

export function meshAddress(ip: string) {
  return addressKind(ip) === 'private' && ip.startsWith('100.')
}

export function boundOverlay(
  device: string,
  address: string,
  devices: Record<
    string,
    { address: string; internal: boolean }[] | undefined
  > = networkInterfaces(),
) {
  if (
    !meshAddress(address) ||
    !Object.hasOwn(devices, device) ||
    !devices[device]?.some(
      (entry) => !entry.internal && entry.address === address,
    )
  )
    throw Error('Expected the configured NetBird interface')
  return address
}

// The native mesh path requires a dedicated, firewalled gateway. A source
// address bind alone cannot control the kernel's egress routes.
export async function forward(
  target: PublicTarget | MeshTarget,
  input: Request,
  overlay?: Overlay,
): Promise<Response> {
  const { method, signal } = input
  const { pathname, search } = new URL(input.url)
  const data = await bodyBytes(input.body, signal)
  signal.throwIfAborted()
  const secure = target.kind === 'https'
  const type = input.headers.get('content-type')
  const authority = secure
    ? target.hostname
    : target.address + ':' + target.port
  if (
    !secure &&
    (!overlay ||
      !meshAddress(target.address) ||
      target.address === overlay.address)
  )
    throw Error('Expected a remote NetBird peer')
  const socket = secure
    ? publicSocket(target)
    : {
        hostname: target.address,
        port: target.port,
        localAddress: boundOverlay(overlay!.device, overlay!.address),
      }
  return new Promise((resolve, reject) => {
    const send = secure ? https : http
    const req = send(
      {
        method,
        signal,
        agent: false,
        family: 4,
        ...socket,
        path: pathname + search,
        headers: {
          host: authority,
          ...(type ? { 'content-type': type } : {}),
          ...(data ? { 'content-length': data.byteLength } : {}),
        },
      },
      (message) => {
        try {
          const { status, type } = reply({
            status: message.statusCode!,
            type: message.headers['content-type'] ?? '',
          })
          const accepted = hasBody(method, status)
          if (!accepted) message.destroy()
          resolve(
            new Response(
              accepted
                ? (Readable.toWeb(message) as ReadableStream<Uint8Array>)
                : null,
              {
                status,
                headers: type ? { 'content-type': type } : {},
              },
            ),
          )
        } catch (error) {
          message.destroy()
          reject(error)
        }
      },
    )
    req.on('upgrade', (_response, socket) => {
      socket.destroy()
      reject(Error('Upgrade denied'))
    })
    req.on('error', reject)
    req.end(data)
  })
}
