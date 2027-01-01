import { fetchOver, type NetBackend } from 'unkernel/web'
import { peerConnector } from '../../network/src/peer-connector.ts'
export { peerConnector }

export function peerHttp(backend: NetBackend, port: number) {
  const connect = peerConnector(backend, port)
  return async (path: string, init: RequestInit) => {
    if (!path.startsWith('/')) throw Error('Invalid preview path')
    const headers = new Headers(init.headers)
    headers.delete('host')
    return fetchOver(connect, 'http://localhost:' + port + path, {
      ...init,
      headers,
    })
  }
}
