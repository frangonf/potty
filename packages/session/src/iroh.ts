import { socketFlows } from '../../unkernel-netbird/src/flows.ts'
import type { Socket } from '@potty/netbird'
import type { GuestOptions } from './guest.ts'
import type { NetBackend } from 'unkernel/web'

// The optional wasm-bindgen module runs in the dedicated guest worker,
// outside Linux. Keep its private key and endpoint out of worker messages.
type Config = NonNullable<GuestOptions['iroh']>
interface Peer {
  id(): string
  pair(id: string): void
  dial(): Promise<Socket>
  accept(): Promise<Socket & { connected(): Promise<void> }>
  close(): Promise<void>
}

export async function joinIroh(assets: string, config: Config) {
  const wasm: {
    default(): Promise<unknown>
    start(relay: string, port: number, publish: boolean): Promise<Peer>
  } = await import(new URL('iroh.js', assets).href)
  await wasm.default()
  const peer = await wasm.start(
    config.relay,
    config.port,
    config.mode === 'publish',
  )
  return irohNetwork(config, peer)
}

export function irohNetwork({ mode, port }: Config, peer: Peer) {
  const id = peer.id()
  const address = '198.18.0.1'
  let paired = false
  let closing: Promise<void> | undefined
  const canDial = () => mode === 'dial' && paired && !closing
  const flows = socketFlows(
    'Iroh',
    (host, destination) =>
      canDial() && host === address && destination === port,
    () => peer.dial(),
    16,
  )

  function close() {
    if (!closing) {
      flows.close()
      closing = peer.close()
    }
    return closing
  }
  const backend: NetBackend = {
    connect: flows.connect,
    async lookup(name) {
      if (
        canDial() &&
        name.toLowerCase().replace(/\.$/, '') === 'peer.potty.test'
      )
        return [address]
      throw Object.assign(Error('Unknown domain'), { code: 'ENOTFOUND' })
    },
    close,
  }

  return {
    id,
    backend,
    pair(remote: string) {
      if (paired || closing) throw Error('Start a fresh guest to pair again')
      if (
        typeof remote !== 'string' ||
        !/^[a-f0-9]{64}$/.test(remote) ||
        remote === id
      )
        throw Error('Enter a different 64-digit Iroh endpoint ID')
      peer.pair(remote)
      paired = true
    },
    async listen(requested: number) {
      if (mode !== 'publish' || requested !== port || closing)
        throw Error('Iroh listener unavailable')
      return { accept: () => peer.accept(), close }
    },
    close,
  }
}
