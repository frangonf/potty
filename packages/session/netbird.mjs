import { createNetbird } from '@potty/netbird'
import { netbirdBackend } from '@potty/unkernel-netbird'

export async function joinNetbird(assets, config) {
  const peer = createNetbird({
    ...config,
    assets,
    listenPorts: config.publish?.map((rule) => rule.port),
  })
  await peer.connect()
  return { peer, backend: netbirdBackend(peer, { owned: true }) }
}
