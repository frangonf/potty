import { createNetbird } from '@potty/netbird'
import { netbirdBackend } from '@potty/unkernel-netbird'

export async function joinNetbird(assets, config) {
  const peer = createNetbird({ ...config, assets })
  await peer.connect()
  return { peer, backend: netbirdBackend(peer, { owned: true }) }
}
